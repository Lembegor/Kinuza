//! mpv on Android: libmpv runs inside Kinuza and draws into a surface under the web view (VideoSurface.kt). Commands use
//! the same JSON IPC as elsewhere, over a Unix socket in the app's private folder.

use std::{
    ffi::{c_char, c_int, c_void, CStr, CString},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU8, Ordering},
        Mutex, OnceLock,
    },
    time::Duration,
};

use anyhow::{anyhow, bail};
use jni::{
    objects::{JObject, JString},
    refs::Global,
    sys::jint,
    EnvUnowned,
};
use serde_json::Value;
use tauri::{AppHandle, Manager};
use tauri_plugin_kinuza_android::Host;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    sync::mpsc::{unbounded_channel, UnboundedSender},
};

use super::{
    attach_ipc,
    media3::{Act, Router, Video},
    Player, OPTIONS,
};

const SOCKET_WAIT: Duration = Duration::from_secs(8);
const SOCKET_NAME: &str = "mpv.sock";
const FONTS_FILE_NAME: &str = "fonts.conf";
const VIDEO_OUTPUT: &str = "gpu-next";
const FORMAT_INT64: c_int = 4;
const FORMAT_DOUBLE: c_int = 5;

const ANDROID_OPTIONS: &[(&str, &str)] = &[
    // The picture turns on when Android hands over the surface.
    ("vo", "null"),
    ("gpu-context", "android"),
    ("opengl-es", "yes"),
    ("ao", "audiotrack,opensles"),
    ("video-sync", "audio"),
    ("hwdec", DECODER_COPY),
    ("hwdec-codecs", "h264,hevc,vp8,vp9,mpeg2video,av1"),
    // The torrent engine already keeps the film on disk; Android closes apps that hold gigabytes of memory.
    ("demuxer-max-bytes", "192MiB"),
    ("demuxer-max-back-bytes", "48MiB"),
];

/// Decodes in hardware and copies plain YUV back, so mpv scales and debands the untouched picture.
const DECODER_COPY: &str = "mediacodec-copy";
/// Keeps frames in the decoder, for video too big to copy. A small tablet still drops frames of 4K here: `mediacodec_embed`
/// would not, but mpv loses the picture for good when that output meets a frame decoded in software.
const DECODER_DIRECT: &str = "mediacodec";
const DECODER_SOFTWARE: &str = "no";
const COPY_LIMIT: u64 = 1920 * 1200;
const COPIED_CODECS: &[&str] = &["h264", "hevc", "vp8", "vp9", "mpeg2video"];

#[repr(C)]
struct MpvHandle {
    _private: [u8; 0],
}

#[link(name = "mpv")]
extern "C" {
    fn mpv_create() -> *mut MpvHandle;
    fn mpv_set_option(handle: *mut MpvHandle, name: *const c_char, format: c_int, data: *mut c_void) -> c_int;
    fn mpv_set_option_string(handle: *mut MpvHandle, name: *const c_char, value: *const c_char) -> c_int;
    fn mpv_get_property(handle: *mut MpvHandle, name: *const c_char, format: c_int, data: *mut c_void) -> c_int;
    fn mpv_set_property_string(handle: *mut MpvHandle, name: *const c_char, value: *const c_char) -> c_int;
    fn mpv_initialize(handle: *mut MpvHandle) -> c_int;
    fn mpv_terminate_destroy(handle: *mut MpvHandle);
    fn mpv_error_string(error: c_int) -> *const c_char;
}

#[link(name = "avcodec")]
extern "C" {
    fn av_jni_set_java_vm(vm: *mut c_void, log: *mut c_void) -> c_int;
    fn av_jni_set_android_app_ctx(context: *mut c_void, log: *mut c_void) -> c_int;
}

/// The running core, as a number because it is a raw pointer owned by [`Core`], and the surface Android lent us.
/// Surface callbacks come on the main thread while the core starts and stops on others, so one lock guards the pair.
struct Shared {
    core: usize,
    surface: Option<Global<JObject<'static>>>,
    size: Option<(jint, jint)>,
}

static SHARED: Mutex<Shared> = Mutex::new(Shared { core: 0, surface: None, size: None });
static APP: OnceLock<AppHandle> = OnceLock::new();

fn shared() -> std::sync::MutexGuard<'static, Shared> {
    SHARED.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn host(app: &AppHandle) -> tauri::State<'_, Host> {
    app.state::<Host>()
}

struct Core {
    handle: *mut MpvHandle,
    socket: PathBuf,
}

// libmpv handles may be used from any thread.
unsafe impl Send for Core {}

impl Drop for Core {
    fn drop(&mut self) {
        shared().core = 0;
        unsafe { mpv_terminate_destroy(self.handle) };
        if let Some(app) = APP.get() {
            host(app).keep_awake(false);
        }
        let _ = std::fs::remove_file(&self.socket);
    }
}

pub struct Process {
    _core: Core,
}

impl Process {
    /// The core lives in this process and ends only when we drop it.
    pub fn alive(&mut self) -> bool {
        true
    }
}

pub fn available(_app: &AppHandle, _data_dir: &Path) -> bool {
    true
}

pub async fn start(app: &AppHandle, data_dir: &Path, surface: bool) -> anyhow::Result<Player> {
    let _ = APP.set(app.clone());
    let display = host(app).display().await;
    prepare_fonts(data_dir);

    let context = ndk_context::android_context();
    unsafe {
        av_jni_set_java_vm(context.vm(), std::ptr::null_mut());
        av_jni_set_android_app_ctx(context.context(), std::ptr::null_mut());
    }

    let socket = data_dir.join(SOCKET_NAME);
    let _ = std::fs::remove_file(&socket);
    let handle = unsafe { mpv_create() };
    if handle.is_null() {
        bail!("libmpv could not create a player");
    }
    let core = Core { handle, socket: socket.clone() };

    let ipc = socket.to_string_lossy().into_owned();
    let rate = format!("{:.3}", if display.refresh_rate > 0.0 { display.refresh_rate } else { 60.0 });
    let own = [("input-ipc-server", ipc.as_str()), ("display-fps-override", rate.as_str())];
    for &(name, value) in OPTIONS.iter().chain(ANDROID_OPTIONS).chain(&own) {
        set_option(core.handle, name, value);
    }
    let code = unsafe { mpv_initialize(core.handle) };
    if code < 0 {
        bail!("libmpv did not initialize: {}", error_text(code));
    }

    {
        let mut shared = shared();
        shared.core = core.handle as usize;
        show_picture(&shared);
    }
    host(app).show_video(surface);

    ANY_FILM.store(display.any_film, Ordering::Relaxed);
    let hdr = display.hdr_types;
    let (commands, replies) = attach_ipc(app, through_router(app.clone(), connect(&socket).await?, !hdr.is_empty()));
    tracing::info!("mpv: started libmpv, display {rate} Hz, hdr types {hdr:?}");
    Ok(Player { process: Process { _core: core }, commands, replies })
}

/// Android has no fontconfig setup of its own: point it at the system fonts and stand in for the ones subtitles name most.
fn prepare_fonts(data_dir: &Path) {
    let file = data_dir.join(FONTS_FILE_NAME);
    let cache = data_dir.join("fontconfig").to_string_lossy().into_owned();
    let alias = |family: &str, stand_in: &str| {
        format!("<alias binding=\"same\"><family>{family}</family><accept><family>{stand_in}</family></accept></alias>")
    };
    let aliases: String = [
        ("Arial", "Roboto"),
        ("Helvetica", "Roboto"),
        ("Segoe UI", "Roboto"),
        ("Verdana", "Roboto"),
        ("Tahoma", "Roboto"),
        ("Trebuchet MS", "Roboto"),
        ("sans-serif", "Roboto"),
        ("Times New Roman", "Noto Serif"),
        ("Georgia", "Noto Serif"),
        ("serif", "Noto Serif"),
    ]
    .iter()
    .map(|(family, stand_in)| alias(family, stand_in))
    .collect();
    let text = format!(
        "<?xml version=\"1.0\"?><fontconfig><dir>/system/fonts</dir><dir>/product/fonts</dir><cachedir>{cache}</cachedir>{aliases}</fontconfig>"
    );
    if let Err(error) = std::fs::write(&file, text) {
        tracing::warn!("mpv: subtitle fonts are not set up: {error}");
        return;
    }
    std::env::set_var("FONTCONFIG_FILE", file);
}

fn text(value: &str) -> CString {
    CString::new(value).unwrap_or_default()
}

/// libmpv builds differ in the options they know, so an unknown one is logged instead of stopping the player.
fn set_option(handle: *mut MpvHandle, name: &str, value: &str) {
    let code = unsafe { mpv_set_option_string(handle, text(name).as_ptr(), text(value).as_ptr()) };
    if code < 0 {
        tracing::warn!("mpv: option {name}={value} was not accepted: {}", error_text(code));
    }
}

fn set_property(core: usize, name: &str, value: &str) {
    let code = unsafe { mpv_set_property_string(core as *mut MpvHandle, text(name).as_ptr(), text(value).as_ptr()) };
    if code < 0 {
        tracing::warn!("mpv: {name}={value} was not accepted: {}", error_text(code));
    }
}

fn error_text(code: c_int) -> String {
    unsafe { CStr::from_ptr(mpv_error_string(code)) }.to_string_lossy().into_owned()
}

fn set_window(core: usize, surface: usize) {
    let mut window = surface as i64;
    unsafe { mpv_set_option(core as *mut MpvHandle, text("wid").as_ptr(), FORMAT_INT64, (&mut window as *mut i64).cast()) };
}

/// Connects the core with the surface once both are there, whichever came first.
fn show_picture(shared: &Shared) {
    let (core, Some(surface)) = (shared.core, &shared.surface) else { return };
    if core == 0 {
        return;
    }
    set_window(core, surface.as_raw() as usize);
    if let Some((width, height)) = shared.size {
        set_property(shared.core, "android-surface-size", &format!("{width}x{height}"));
    }
    set_property(shared.core, "vo", VIDEO_OUTPUT);
}

#[no_mangle]
pub extern "system" fn Java_com_lembegor_kinuza_host_VideoSurface_nativeCreated<'local>(
    mut env: EnvUnowned<'local>,
    _view: JObject<'local>,
    surface: JObject<'local>,
) {
    let _ = env
        .with_env(|env| -> Result<(), jni::errors::Error> {
            let kept = env.new_global_ref(&surface)?;
            let mut shared = shared();
            shared.surface = Some(kept);
            show_picture(&shared);
            Ok(())
        })
        .into_outcome();
}

#[no_mangle]
pub extern "system" fn Java_com_lembegor_kinuza_host_VideoSurface_nativeChanged<'local>(
    _env: EnvUnowned<'local>,
    _view: JObject<'local>,
    width: jint,
    height: jint,
) {
    let mut shared = shared();
    shared.size = Some((width, height));
    if shared.core != 0 {
        set_property(shared.core, "android-surface-size", &format!("{width}x{height}"));
    }
}

/// Setting `vo` waits until mpv has closed the old output, so the surface is free to go when this returns.
#[no_mangle]
pub extern "system" fn Java_com_lembegor_kinuza_host_VideoSurface_nativeDestroyed<'local>(_env: EnvUnowned<'local>, _view: JObject<'local>) {
    let mut shared = shared();
    if shared.core != 0 {
        set_property(shared.core, "vo", "null");
        set_window(shared.core, 0);
    }
    shared.surface = None;
}

const NO_FILMS: u8 = 0;
const LARGE_FILMS: u8 = 1;
const ALL_FILMS: u8 = 2;
static SYSTEM_PICTURE: AtomicU8 = AtomicU8::new(LARGE_FILMS);

/// Which films the system's decoder may show. More of them counts from the next film on; fewer at once, because then the
/// viewer has asked for something only mpv can do to the picture.
pub fn set_system_picture(films: &str) {
    let films = match films {
        "off" => NO_FILMS,
        "all" => ALL_FILMS,
        _ => LARGE_FILMS,
    };
    if films < SYSTEM_PICTURE.swap(films, Ordering::Relaxed) {
        if let Some(events) = PICTURE_EVENTS.lock().ok().and_then(|events| events.clone()) {
            let _ = events.send(Input::Recalled);
        }
    }
}

static ANY_FILM: AtomicBool = AtomicBool::new(false);

/// With the sound moved against the picture mpv's subtitles would follow the sound, so only films mpv cannot show go to the
/// system then.
static SOUND_MOVED: AtomicBool = AtomicBool::new(false);

fn for_the_system(width: u64, height: u64) -> bool {
    let all = SYSTEM_PICTURE.load(Ordering::Relaxed) == ALL_FILMS && !SOUND_MOVED.load(Ordering::Relaxed);
    width * height > COPY_LIMIT || ANY_FILM.load(Ordering::Relaxed) || all
}

/// Whether the command moves the sound that was in its place until now.
fn moves_sound(message: &Value) -> bool {
    let word = |index: usize| message.pointer(&format!("/command/{index}"));
    if word(0).and_then(Value::as_str) != Some("set_property") || word(1).and_then(Value::as_str) != Some("audio-delay") {
        return false;
    }
    let moved = word(2).and_then(Value::as_f64).is_some_and(|delay| delay.abs() > 0.001);
    !SOUND_MOVED.swap(moved, Ordering::Relaxed) && moved
}

enum Input {
    Page(Value),
    Mpv(Value),
    Decided(bool),
    Recalled,
    Picture(String, String),
    Saved(Value, Result<(), String>),
}

static PICTURE_EVENTS: Mutex<Option<UnboundedSender<Input>>> = Mutex::new(None);

/// Puts the router of media3.rs between the interface and mpv's socket.
fn through_router(app: AppHandle, socket: tokio::net::UnixStream, hdr_screen: bool) -> tokio::io::DuplexStream {
    let (page, ours) = tokio::io::duplex(256 * 1024);
    let (page_reads, mut page_writes) = tokio::io::split(ours);
    let (mpv_reads, mut mpv_writes) = socket.into_split();
    let (sender, mut inputs) = unbounded_channel();
    if let Ok(mut events) = PICTURE_EVENTS.lock() {
        *events = Some(sender.clone());
    }
    let page_ends = read_lines(page_reads, sender.clone(), Input::Page);
    let mpv_ends = read_lines(mpv_reads, sender.clone(), Input::Mpv);
    tokio::spawn(async move {
        let mut router = Router::new();
        let mut ends = Box::pin(async move { tokio::select! { _ = page_ends => (), _ = mpv_ends => () } });
        loop {
            let input = tokio::select! {
                biased;
                input = inputs.recv() => input,
                _ = &mut ends => None,
            };
            let acts = match input {
                None => break,
                Some(Input::Page(message)) => {
                    let mut acts = if moves_sound(&message) {
                        router.recalled(SYSTEM_PICTURE.load(Ordering::Relaxed) != NO_FILMS, for_the_system)
                    } else {
                        Vec::new()
                    };
                    acts.extend(router.from_page(message));
                    acts
                }
                Some(Input::Mpv(message)) => router.from_mpv(message, SYSTEM_PICTURE.load(Ordering::Relaxed) != NO_FILMS, hdr_screen, for_the_system),
                Some(Input::Recalled) => router.recalled(SYSTEM_PICTURE.load(Ordering::Relaxed) != NO_FILMS, for_the_system),
                Some(Input::Decided(yes)) => router.decided(yes),
                Some(Input::Saved(request, outcome)) => vec![Router::saved(&request, outcome)],
                Some(Input::Picture(kind, detail)) => picture_event(&mut router, &kind, &detail),
            };
            for act in acts {
                let written = match act {
                    Act::Page(message) => page_writes.write_all(format!("{message}\n").as_bytes()).await,
                    Act::Mpv(message) => mpv_writes.write_all(format!("{message}\n").as_bytes()).await,
                    act => {
                        carry_out(&app, act, &sender);
                        Ok(())
                    }
                };
                if written.is_err() {
                    break;
                }
            }
        }
        host(&app).picture_close();
    });
    page
}

/// Ends when the other side closes; what it sent before that is in the queue by then.
fn read_lines<R>(reader: R, sender: UnboundedSender<Input>, wrap: fn(Value) -> Input) -> tokio::task::JoinHandle<()>
where
    R: tokio::io::AsyncRead + Unpin + Send + 'static,
{
    tokio::spawn(async move {
        let mut lines = BufReader::new(reader).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Ok(message) = serde_json::from_str(&line) {
                let _ = sender.send(wrap(message));
            }
        }
    })
}

fn picture_event(router: &mut Router, kind: &str, detail: &str) -> Vec<Act> {
    match kind {
        "ready" => router.ready(detail.parse().unwrap_or(-1)),
        "waiting" => router.waiting(),
        "stats" => {
            if let Ok(Value::Object(stats)) = serde_json::from_str(detail) {
                router.stats(stats);
            }
            Vec::new()
        }
        "failed" => {
            tracing::warn!("media3: gave the film back to mpv: {detail}");
            router.failed()
        }
        _ => Vec::new(),
    }
}

fn carry_out(app: &AppHandle, act: Act, answers: &UnboundedSender<Input>) {
    let kotlin = host(app);
    match act {
        Act::Decide { video, hdr } => {
            let (app, answers) = (app.clone(), answers.clone());
            tauri::async_runtime::spawn(async move {
                let yes = decides(&app, &video, hdr).await;
                let _ = answers.send(Input::Decided(yes));
            });
        }
        Act::SaveFrame { path, request } => {
            let (app, answers) = (app.clone(), answers.clone());
            tauri::async_runtime::spawn(async move {
                let outcome = host(&app).picture_save(&path).await;
                let _ = answers.send(Input::Saved(request, outcome));
            });
        }
        Act::Open(address) => kotlin.picture_open(&address),
        Act::Seek { at, number } => kotlin.picture_seek(at, number),
        Act::Run(on) => kotlin.picture_run(on),
        Act::Speed(speed) => kotlin.picture_speed(speed),
        Act::Shape { zoom, aspect } => kotlin.picture_shape(zoom, aspect),
        Act::Styled(on) => kotlin.picture_styled(on),
        Act::Close => kotlin.picture_close(),
        Act::Mpv(_) | Act::Page(_) => {}
    }
}

async fn decides(app: &AppHandle, video: &Video, hdr: bool) -> bool {
    let yes = host(app).picture_decodes(&video.codec, video.ten_bit, video.width, video.height, video.fps, video.dolby_vision).await;
    let Video { codec, ten_bit, width, height, fps, dolby_vision, .. } = video;
    tracing::info!(
        "media3: {codec} {width}x{height} at {fps:.3} fps ten_bit={ten_bit} dolby_vision={dolby_vision} hdr={hdr}: {}",
        if yes { "the system shows the picture" } else { "stays with mpv" }
    );
    yes
}

/// The time of the sound, which the system's picture follows (MpvClock in SystemPicture.kt).
#[no_mangle]
pub extern "system" fn Java_com_lembegor_kinuza_host_MpvClock_nativeTime<'local>(_env: EnvUnowned<'local>, _clock: JObject<'local>) -> f64 {
    let shared = shared();
    if shared.core == 0 {
        return f64::NAN;
    }
    let number = |name: &str| {
        let mut value = 0f64;
        let code = unsafe {
            mpv_get_property(shared.core as *mut MpvHandle, text(name).as_ptr(), FORMAT_DOUBLE, (&mut value as *mut f64).cast())
        };
        (code >= 0).then_some(value)
    };
    // The time of the sound does not count the delay the viewer gave it, and the picture has to be ahead by that much.
    number("audio-pts").or_else(|| number("time-pos")).map_or(f64::NAN, |time| time + number("audio-delay").unwrap_or(0.0))
}

#[no_mangle]
pub extern "system" fn Java_com_lembegor_kinuza_host_HostPlugin_nativePicture<'local>(
    mut env: EnvUnowned<'local>,
    _plugin: JObject<'local>,
    kind: JString<'local>,
    detail: JString<'local>,
) {
    let _ = env
        .with_env(|_env| -> Result<(), jni::errors::Error> {
            if let Some(events) = PICTURE_EVENTS.lock().ok().and_then(|events| events.clone()) {
                let _ = events.send(Input::Picture(kind.to_string(), detail.to_string()));
            }
            Ok(())
        })
        .into_outcome();
}

async fn connect(socket: &Path) -> anyhow::Result<tokio::net::UnixStream> {
    let deadline = tokio::time::Instant::now() + SOCKET_WAIT;
    loop {
        match tokio::net::UnixStream::connect(socket).await {
            Ok(stream) => return Ok(stream),
            Err(_) if tokio::time::Instant::now() < deadline => tokio::time::sleep(Duration::from_millis(80)).await,
            Err(error) => return Err(anyhow!("mpv did not open its control socket: {error}")),
        }
    }
}

pub async fn stop(player: Player) {
    drop(player);
}

pub fn surface(_process: &Process, shown: bool) {
    if let Some(app) = APP.get() {
        host(app).show_video(shown);
    }
}

pub fn place(rect: [i32; 4]) {
    if let Some(app) = APP.get() {
        host(app).place_video(rect);
    }
}

/// Picks the decoder that keeps the most of the picture: hardware frames come back as 8 bits, so 10-bit video that the
/// processor can keep up with is decoded in software.
fn decoder_for(codec: &str, profile: &str, width: u64, height: u64) -> &'static str {
    if width * height > COPY_LIMIT {
        return DECODER_DIRECT;
    }
    let ten_bit = profile.contains("10") || profile.contains("Profile 2");
    if ten_bit || !COPIED_CODECS.contains(&codec) {
        DECODER_SOFTWARE
    } else {
        DECODER_COPY
    }
}

static PAUSED: AtomicBool = AtomicBool::new(true);
static IDLE: AtomicBool = AtomicBool::new(true);
static FILM: Mutex<Film> = Mutex::new(Film { decoder: "", fps: 0.0 });

struct Film {
    decoder: &'static str,
    fps: f64,
}

fn note_tracks(app: &AppHandle, tracks: &Value) {
    let video = tracks.as_array().into_iter().flatten().find(|track| {
        track.get("type").and_then(Value::as_str) == Some("video") && track.get("image").and_then(Value::as_bool) != Some(true)
    });
    let Some(video) = video else { return };
    let word = |name: &str| video.get(name).and_then(Value::as_str).unwrap_or_default();
    let number = |name: &str| video.get(name).and_then(Value::as_u64).unwrap_or_default();
    let (width, height) = (number("demux-w"), number("demux-h"));
    if width == 0 || height == 0 {
        return;
    }
    let decoder = decoder_for(word("codec"), word("codec-profile"), width, height);
    let fps = video.get("demux-fps").and_then(Value::as_f64).unwrap_or_default();
    let mut film = FILM.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if film.fps != fps {
        film.fps = fps;
        host(app).frame_rate(if playing() { fps } else { 0.0 });
    }
    if film.decoder == decoder {
        return;
    }
    film.decoder = decoder;
    drop(film);
    tracing::info!("mpv: {} {} {width}x{height} at {fps:.3} fps decodes with hwdec={decoder}", word("codec"), word("codec-profile"));
    // Off this task: mpv answers only after it has looked at the option, and its events wait for this task.
    tauri::async_runtime::spawn_blocking(move || {
        let shared = shared();
        if shared.core != 0 {
            set_property(shared.core, "hwdec", decoder);
        }
    });
}

fn playing() -> bool {
    !PAUSED.load(Ordering::Relaxed) && !IDLE.load(Ordering::Relaxed)
}

/// The screen stays on, and the display keeps the film's rate, only while a film plays.
pub fn on_event(app: &AppHandle, message: &Value) {
    if message.get("event").and_then(Value::as_str) != Some("property-change") {
        return;
    }
    let data = message.get("data").unwrap_or(&Value::Null);
    let flag = match message.get("name").and_then(Value::as_str) {
        Some("pause") => &PAUSED,
        Some("idle-active") => &IDLE,
        Some("track-list") => return note_tracks(app, data),
        _ => return,
    };
    let before = playing();
    flag.store(data.as_bool().unwrap_or(true), Ordering::Relaxed);
    let now = playing();
    if before != now {
        let fps = FILM.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).fps;
        host(app).keep_awake(now);
        host(app).frame_rate(if now { fps } else { 0.0 });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_moved_sound_is_noticed_once() {
        let set = |delay: f64| moves_sound(&serde_json::json!({ "command": ["set_property", "audio-delay", delay] }));
        assert!(!set(0.0) && set(0.3) && !set(0.4) && !set(0.0) && set(-0.2));
        assert!(!moves_sound(&serde_json::json!({ "command": ["set_property", "volume", 3] })));
    }

    #[test]
    fn decoders_keep_ten_bits_where_the_processor_can() {
        assert_eq!(decoder_for("h264", "High", 1920, 1080), DECODER_COPY);
        assert_eq!(decoder_for("h264", "High 10", 1920, 1080), DECODER_SOFTWARE);
        assert_eq!(decoder_for("hevc", "Main 10", 1920, 1080), DECODER_SOFTWARE);
        assert_eq!(decoder_for("hevc", "Main 10", 3840, 2160), DECODER_DIRECT);
        assert_eq!(decoder_for("av1", "Main", 1920, 1080), DECODER_SOFTWARE);
        assert_eq!(decoder_for("mpeg4", "Advanced Simple Profile", 720, 400), DECODER_SOFTWARE);
    }
}
