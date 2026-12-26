#![cfg_attr(not(any(windows, target_os = "macos", target_os = "android")), allow(dead_code, unused_imports, unused_variables))]

//! The mpv player as every platform sees it: the commands the interface calls, the whitelists that guard them and
//! mpv's JSON IPC protocol. How mpv runs and where it draws lives in the platform modules.

#[cfg(target_os = "android")]
mod android;
#[cfg(any(target_os = "android", test))]
mod media3;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "android")]
use android as platform;
#[cfg(target_os = "macos")]
use macos as platform;
#[cfg(windows)]
use windows as platform;

#[cfg(target_os = "android")]
pub use android::set_system_picture;
#[cfg(windows)]
pub use windows::{executable, has_bundled};

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader},
    sync::{mpsc, oneshot, Mutex},
};

use crate::{files::FileGrants, AppState};

const REPLY_WAIT: Duration = Duration::from_secs(5);
const TIME_EVENT_EVERY: Duration = Duration::from_millis(200);
/// While the controls are hidden nobody sees the clock, and every event wakes the web view.
const QUIET_TIME_EVENT_EVERY: Duration = Duration::from_secs(1);
const CACHE_EVENT_EVERY: Duration = Duration::from_secs(1);
const QUIET_CACHE_EVENT_EVERY: Duration = Duration::from_secs(5);

static QUIET: AtomicBool = AtomicBool::new(false);
const APPROXIMATE_ARCHIVE_BYTES: u64 = 33 * 1024 * 1024;
const EVENT_NAME: &str = "mpv-event";
const SUBTITLES_FOLDER_NAME: &str = "mpv-subtitles";

/// Options mpv gets on every platform; the platform modules add how it draws and how we talk to it.
const OPTIONS: &[(&str, &str)] = &[
    ("config", "no"),
    ("idle", "yes"),
    ("keep-open", "yes"),
    ("force-window", "no"),
    ("osc", "no"),
    ("osd-level", "0"),
    ("input-default-bindings", "no"),
    ("media-controls", "no"),
    ("input-vo-keyboard", "no"),
    ("input-cursor", "no"),
    ("cursor-autohide", "no"),
    ("terminal", "no"),
    ("hwdec", "auto-safe"),
    ("interpolation", "no"),
    ("audio-channels", "auto"),
    ("audio-exclusive", "no"),
    ("sub-auto", "no"),
    ("audio-file-auto", "no"),
    ("hr-seek", "yes"),
    ("volume-max", "150"),
    ("screenshot-format", "png"),
    ("screenshot-png-compression", "4"),
    ("cache", "yes"),
    ("cache-secs", "300"),
    ("demuxer-max-bytes", "1500MiB"),
    ("demuxer-max-back-bytes", "150MiB"),
    ("demuxer-readahead-secs", "300"),
    ("cache-pause-initial", "yes"),
    ("cache-pause-wait", "2"),
    ("network-timeout", "600"),
    ("stream-lavf-o", "reconnect=1,reconnect_streamed=1,reconnect_delay_max=5"),
    ("sub-border-size", "2.5"),
    ("sub-shadow-offset", "1"),
    ("sub-margin-y", "54"),
];

const ALLOWED_PROPERTIES: &[&str] = &[
    "cache-pause-wait",
    "volume",
    "mute",
    "speed",
    "pause",
    "start",
    "alang",
    "audio-delay",
    "sub-scale",
    "sub-delay",
    "sid",
    "aid",
    "interpolation",
    "video-sync",
    "volume-max",
    "sub-font",
    "sub-color",
    "sub-back-color",
    "sub-border-color",
    "sub-border-style",
    "sub-border-size",
    "sub-shadow-offset",
    "sub-pos",
    "sub-visibility",
    "secondary-sid",
    "secondary-sub-visibility",
    "secondary-sub-delay",
    "video-zoom",
    "video-pan-x",
    "video-pan-y",
    "video-aspect-override",
    "scale",
    "cscale",
    "dscale",
    "deband",
];

const AUDIO_FILTERS: &[(&str, &str)] = &[
    ("off", ""),
    ("night", "lavfi=[acompressor=threshold=0.05:ratio=6:attack=15:release=300:knee=4:makeup=3,alimiter=limit=0.95:level=false]"),
    ("level", "lavfi=[dynaudnorm=f=250:g=15:p=0.9:m=8:s=0]"),
    ("dialogue", "lavfi=[highpass=f=100,equalizer=f=2600:t=q:w=1.1:g=6,equalizer=f=250:t=q:w=1:g=-3,acompressor=threshold=0.1:ratio=3:attack=10:release=200:makeup=2,alimiter=limit=0.95:level=false]"),
];

const MPV_LOG_LEVEL: &str = "info";
const MPV_LOG_LINES_PER_FILE: usize = 160;

const STATS_PROPERTIES: &[&str] = &[
    "speed",
    "video-codec",
    "video-format",
    "width",
    "height",
    "container-fps",
    "estimated-vf-fps",
    "display-fps",
    "estimated-display-fps",
    "vsync-jitter",
    "video-sync",
    "current-ao",
    "audio-device",
    "current-gpu-context",
    "display-names",
    "display-width",
    "display-height",
    "display-hidpi-scale",
    "video-params/pixelformat",
    "video-out-params/pixelformat",
    "video-params/sig-peak",
    "mpv-version",
    "ffmpeg-version",
    "video-bitrate",
    "audio-codec-name",
    "audio-bitrate",
    "audio-params/channel-count",
    "audio-params/samplerate",
    "hwdec-current",
    "frame-drop-count",
    "decoder-frame-drop-count",
    "demuxer-cache-duration",
    "video-params/gamma",
    "video-params/primaries",
    "current-vo",
];

const SCREENSHOT_FOLDER_NAME: &str = "Kinuza";
const LOADFILE_FLAGS: &[&str] = &["replace", "append"];

const OBSERVED: &[&str] = &[
    "time-pos",
    "duration",
    "pause",
    "paused-for-cache",
    "seeking",
    "eof-reached",
    "idle-active",
    "demuxer-cache-state",
    "track-list",
    "chapter-list",
    "video-params",
    "vo-configured",
    "volume",
    "mute",
    "speed",
    "sub-text",
    "secondary-sub-text",
];

#[cfg(not(any(windows, target_os = "macos", target_os = "android")))]
mod platform {
    use std::path::Path;

    use serde_json::Value;
    use tauri::AppHandle;

    pub struct Process;

    impl Process {
        pub fn alive(&mut self) -> bool {
            false
        }
    }

    pub fn available(_app: &AppHandle, _data_dir: &Path) -> bool {
        false
    }

    pub async fn start(_app: &AppHandle, _data_dir: &Path, _surface: bool) -> anyhow::Result<super::Player> {
        anyhow::bail!("embedding mpv is not supported on this system")
    }

    pub async fn stop(_player: super::Player) {}

    pub fn surface(_process: &Process, _shown: bool) {}

    pub fn place(_rect: [i32; 4]) {}

    pub fn on_event(_app: &AppHandle, _message: &Value) {}
}

#[cfg(not(windows))]
pub fn executable(_app: &AppHandle, _data_dir: &Path) -> Option<PathBuf> {
    None
}

#[cfg(not(windows))]
pub fn has_bundled(_app: &AppHandle) -> bool {
    false
}

#[derive(Default)]
pub struct MpvState {
    #[cfg_attr(not(windows), allow(dead_code))]
    install: Mutex<()>,
    installing: AtomicBool,
    downloaded_bytes: AtomicU64,
    total_bytes: AtomicU64,
    surface: AtomicBool,
    player: Mutex<Option<Player>>,
}

type Replies = Arc<std::sync::Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>;

static NEXT_REQUEST: AtomicU64 = AtomicU64::new(1);

struct Player {
    process: platform::Process,
    commands: mpsc::UnboundedSender<String>,
    replies: Replies,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvStatus {
    installed: bool,
    installing: bool,
    downloaded_bytes: u64,
    total_bytes: u64,
}

#[tauri::command(async)]
pub fn mpv_status(handle: AppHandle, app: State<'_, AppState>, mpv: State<'_, MpvState>) -> MpvStatus {
    let total = mpv.total_bytes.load(Ordering::Relaxed);
    MpvStatus {
        installed: platform::available(&handle, &app.data_dir),
        installing: mpv.installing.load(Ordering::Relaxed),
        downloaded_bytes: mpv.downloaded_bytes.load(Ordering::Relaxed),
        total_bytes: if total > 0 { total } else { APPROXIMATE_ARCHIVE_BYTES },
    }
}

#[tauri::command]
pub async fn mpv_install(handle: AppHandle, app: State<'_, AppState>, mpv: State<'_, MpvState>) -> Result<(), String> {
    #[cfg(windows)]
    return windows::install(&handle, &app.data_dir, &mpv).await;
    #[cfg(not(windows))]
    {
        let _ = (handle, app, mpv);
        Err("mpv_unsupported".to_owned())
    }
}

/// Talks mpv's JSON IPC over `stream`: replies go back to whoever sent the request, events go to the interface.
fn attach_ipc<S>(app: &AppHandle, stream: S) -> (mpsc::UnboundedSender<String>, Replies)
where
    S: AsyncRead + AsyncWrite + Send + 'static,
{
    let (reader, mut writer) = tokio::io::split(stream);
    let (commands, mut queue) = mpsc::unbounded_channel::<String>();

    tokio::spawn(async move {
        while let Some(line) = queue.recv().await {
            if writer.write_all(line.as_bytes()).await.is_err() || writer.write_all(b"\n").await.is_err() {
                break;
            }
        }
    });

    let events = app.clone();
    let replies: Replies = Arc::default();
    let waiting = replies.clone();
    let recover = commands.clone();
    tokio::spawn(async move {
        let mut lines = BufReader::new(reader).lines();
        let mut last_time: Option<Instant> = None;
        let mut last_cache: Option<Instant> = None;
        let mut journal = Journal::default();
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(message) = serde_json::from_str::<Value>(&line) else { continue };
            if message.get("event").is_none() {
                let id = message.get("request_id").and_then(Value::as_u64).unwrap_or(0);
                if let Some(reply) = waiting.lock().ok().and_then(|mut waiting| waiting.remove(&id)) {
                    let outcome = match message.get("error").and_then(Value::as_str) {
                        None | Some("success") => Ok(message.get("data").cloned().unwrap_or(Value::Null)),
                        Some(error) => Err(error.to_owned()),
                    };
                    let _ = reply.send(outcome);
                }
                continue;
            }
            if audio_filter_failed(&message) {
                tracing::warn!("mpv: this player cannot build the sound filter, playing without it");
                let _ = recover.send(json!({ "command": ["set_property", "af", ""] }).to_string());
                let _ = events.emit(EVENT_NAME, json!({ "event": AUDIO_FILTER_FAILED }));
            }
            if journal.note(&message) {
                continue;
            }
            let quiet = QUIET.load(Ordering::Relaxed);
            let regular = match message.get("name").and_then(Value::as_str) {
                Some("time-pos") => Some((&mut last_time, if quiet { QUIET_TIME_EVENT_EVERY } else { TIME_EVENT_EVERY })),
                Some("demuxer-cache-state") => Some((&mut last_cache, if quiet { QUIET_CACHE_EVENT_EVERY } else { CACHE_EVENT_EVERY })),
                // After a jump the first time is news, however soon it comes.
                Some("seeking" | "pause") => {
                    (last_time, last_cache) = (None, None);
                    None
                }
                _ => None,
            };
            if let Some((last, every)) = regular {
                if last.is_some_and(|last| last.elapsed() < every) {
                    continue;
                }
                *last = Some(Instant::now());
            }
            if message.get("event").and_then(Value::as_str) == Some("end-file") && message.get("reason").and_then(Value::as_str) == Some("error") {
                tracing::warn!("mpv: playback failed: {}", message.get("file_error").and_then(|error| error.as_str()).unwrap_or("unknown error"));
            }
            platform::on_event(&events, &message);
            let _ = events.emit(EVENT_NAME, message);
        }
        if let Ok(mut waiting) = waiting.lock() {
            for (_, reply) in waiting.drain() {
                let _ = reply.send(Err("mpv_gone".to_owned()));
            }
        }
        let _ = events.emit(EVENT_NAME, json!({ "event": "shutdown" }));
    });

    for (id, name) in OBSERVED.iter().enumerate() {
        let _ = commands.send(json!({ "command": ["observe_property", id + 1, name] }).to_string());
    }
    let _ = commands.send(json!({ "command": ["request_log_messages", MPV_LOG_LEVEL] }).to_string());
    (commands, replies)
}

const AUDIO_FILTER_FAILED: &str = "audio-filter-failed";

fn audio_filter_failed(message: &Value) -> bool {
    message.get("event").and_then(Value::as_str) == Some("log-message")
        && message.get("text").and_then(Value::as_str).is_some_and(|text| text.contains("Audio filter initialized failed"))
}

#[derive(Default)]
struct Journal {
    time: f64,
    speed: Option<f64>,
    paused: Option<bool>,
    lines: usize,
}

impl Journal {
    fn note(&mut self, message: &Value) -> bool {
        let event = message.get("event").and_then(Value::as_str).unwrap_or("");
        let data = message.get("data");
        match (event, message.get("name").and_then(Value::as_str)) {
            ("log-message", _) => {
                self.log_line(message);
                return true;
            }
            ("start-file", _) => self.lines = 0,
            ("end-file", _) => {
                let reason = message.get("reason").and_then(Value::as_str).unwrap_or("-");
                tracing::info!("mpv: file ended at {:.0}s reason={reason}", self.time);
            }
            ("property-change", Some("time-pos")) => {
                if let Some(time) = data.and_then(Value::as_f64) {
                    self.time = time;
                }
            }
            ("property-change", Some("speed")) => {
                if let Some(speed) = data.and_then(Value::as_f64) {
                    if self.speed.is_some_and(|last| (last - speed).abs() > f64::EPSILON) {
                        tracing::info!("mpv: speed {speed:.2} at {:.0}s", self.time);
                    }
                    self.speed = Some(speed);
                }
            }
            ("property-change", Some("pause")) => {
                if let Some(paused) = data.and_then(Value::as_bool) {
                    if self.paused.is_some_and(|last| last != paused) {
                        tracing::info!("mpv: {} at {:.0}s", if paused { "paused" } else { "resumed" }, self.time);
                    }
                    self.paused = Some(paused);
                }
            }
            _ => {}
        }
        false
    }

    fn log_line(&mut self, message: &Value) {
        if self.lines >= MPV_LOG_LINES_PER_FILE {
            return;
        }
        self.lines += 1;
        let prefix = message.get("prefix").and_then(Value::as_str).unwrap_or("-");
        let text = message.get("text").and_then(Value::as_str).unwrap_or("").trim_end();
        if text.is_empty() {
            return;
        }
        let ending = if self.lines == MPV_LOG_LINES_PER_FILE { " (further mpv lines for this file are skipped)" } else { "" };
        match message.get("level").and_then(Value::as_str) {
            Some("fatal" | "error") => tracing::error!("mpv[{prefix}]: {text}{ending}"),
            Some("warn") => tracing::warn!("mpv[{prefix}]: {text}{ending}"),
            _ => tracing::info!("mpv[{prefix}]: {text}{ending}"),
        }
    }
}

async fn send(app: &AppHandle, state: &MpvState, data_dir: &Path, command: Value) -> Result<Value, String> {
    let (commands, replies) = {
        let mut player = state.player.lock().await;
        let alive = match player.as_mut() {
            Some(running) => running.process.alive() && !running.commands.is_closed(),
            None => false,
        };
        if !alive {
            drop(player.take());
            *player = Some(platform::start(app, data_dir, state.surface.load(Ordering::Relaxed)).await.map_err(|error| {
                tracing::warn!("mpv: could not start: {error:#}");
                "mpv_start_failed".to_owned()
            })?);
        }
        let running = player.as_ref().ok_or_else(|| "mpv_start_failed".to_owned())?;
        (running.commands.clone(), running.replies.clone())
    };
    let id = NEXT_REQUEST.fetch_add(1, Ordering::Relaxed);
    let (reply, answer) = oneshot::channel();
    if let Ok(mut waiting) = replies.lock() {
        waiting.insert(id, reply);
    }
    let name = command.get(0).and_then(Value::as_str).unwrap_or("").to_owned();
    if commands.send(json!({ "command": command, "request_id": id }).to_string()).is_err() {
        if let Ok(mut waiting) = replies.lock() {
            waiting.remove(&id);
        }
        return Err("mpv_gone".to_owned());
    }
    match tokio::time::timeout(REPLY_WAIT, answer).await {
        Ok(Ok(Ok(data))) => Ok(data),
        Ok(Ok(Err(error))) => {
            if name != "get_property" {
                tracing::warn!("mpv: {name} failed: {error}");
            }
            Err(format!("mpv_failed:{error}"))
        }
        Ok(Err(_)) => Err("mpv_gone".to_owned()),
        Err(_) => {
            if let Ok(mut waiting) = replies.lock() {
                waiting.remove(&id);
            }
            Err("mpv_timeout".to_owned())
        }
    }
}

fn is_plain(value: &Value) -> bool {
    matches!(value, Value::String(_) | Value::Number(_) | Value::Bool(_))
}

fn allowed_command(command: &[Value], stream_base_url: &str, grants: &FileGrants) -> bool {
    if !command.iter().all(is_plain) {
        return false;
    }
    let text = |index: usize| command.get(index).and_then(Value::as_str);
    match text(0) {
        Some("seek") => command.len() <= 3,
        Some("stop") => command.len() == 1,
        Some("loadfile") => {
            let from_our_server = text(1).is_some_and(|url| url.starts_with(&format!("{stream_base_url}/")));
            let flag_ok = command.len() == 2 || text(2).is_some_and(|flag| LOADFILE_FLAGS.contains(&flag));
            from_our_server && command.len() <= 3 && flag_ok
        }
        Some("sub-add") => command.len() <= 5 && text(1).is_some_and(|path| grants.may_read(Path::new(path))),
        Some("sub-remove") => command.len() == 2 && command[1].is_number(),
        Some("audio-add") => command.len() <= 4 && text(1).is_some_and(|url| url.starts_with(&format!("{stream_base_url}/"))),
        _ => false,
    }
}

#[tauri::command]
pub async fn mpv_command(
    app: AppHandle,
    state: State<'_, AppState>,
    mpv: State<'_, MpvState>,
    grants: State<'_, FileGrants>,
    command: Vec<Value>,
) -> Result<(), String> {
    if !allowed_command(&command, &state.stream_base_url, &grants) {
        tracing::warn!("mpv: refused command {:?}", command.first());
        return Err("mpv_command_refused".to_owned());
    }
    send(&app, &mpv, &state.data_dir, Value::Array(command)).await.map(|_| ())
}

#[tauri::command]
pub async fn mpv_warm(app: AppHandle, state: State<'_, AppState>, mpv: State<'_, MpvState>) -> Result<(), String> {
    if !platform::available(&app, &state.data_dir) {
        return Ok(());
    }
    send(&app, &mpv, &state.data_dir, json!(["get_property", "idle-active"])).await.map(|_| ())
}

#[tauri::command]
pub fn mpv_quiet(on: bool) {
    QUIET.store(on, Ordering::Relaxed);
}

/// Shows or hides mpv's picture behind the interface while the player is open.
#[tauri::command]
pub async fn mpv_surface(mpv: State<'_, MpvState>, shown: bool) -> Result<(), String> {
    mpv.surface.store(shown, Ordering::Relaxed);
    if let Some(player) = mpv.player.lock().await.as_ref() {
        platform::surface(&player.process, shown);
    }
    Ok(())
}

static PLACED: std::sync::Mutex<Option<[i32; 4]>> = std::sync::Mutex::new(None);

pub(super) fn placed() -> Option<[i32; 4]> {
    PLACED.lock().ok().and_then(|placed| *placed)
}

#[tauri::command]
pub fn mpv_place(x: f64, y: f64, width: f64, height: f64) {
    if ![x, y, width, height].iter().all(|value| value.is_finite()) {
        return;
    }
    let rect = [x.round() as i32, y.round() as i32, (width.round() as i32).max(1), (height.round() as i32).max(1)];
    if let Ok(mut placed) = PLACED.lock() {
        *placed = Some(rect);
    }
    platform::place(rect);
}

#[tauri::command]
pub async fn mpv_set(app: AppHandle, state: State<'_, AppState>, mpv: State<'_, MpvState>, name: String, value: Value) -> Result<(), String> {
    if !ALLOWED_PROPERTIES.contains(&name.as_str()) || !is_plain(&value) {
        tracing::warn!("mpv: refused to set {name}");
        return Err("mpv_property_refused".to_owned());
    }
    send(&app, &mpv, &state.data_dir, json!(["set_property", name, value])).await.map(|_| ())
}

/// Gives mpv a subtitle as text and answers with the file it was put in, by which mpv names the track.
#[tauri::command]
pub async fn mpv_add_subtitle_text(
    app: AppHandle,
    state: State<'_, AppState>,
    mpv: State<'_, MpvState>,
    text: String,
    title: String,
    select: bool,
) -> Result<String, String> {
    let folder = state.data_dir.join(SUBTITLES_FOLDER_NAME);
    tokio::fs::create_dir_all(&folder).await.map_err(|error| error.to_string())?;
    let extension = if text.contains("[Script Info]") {
        "ass"
    } else if text.trim_start_matches('\u{feff}').starts_with("WEBVTT") {
        "vtt"
    } else {
        "srt"
    };
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|time| time.as_micros()).unwrap_or(0);
    let path = folder.join(format!("{stamp}.{extension}"));
    tokio::fs::write(&path, text).await.map_err(|error| error.to_string())?;
    let path = path.to_string_lossy().into_owned();
    // "auto" adds the track and leaves the shown one alone.
    let flag = if select { "select" } else { "auto" };
    send(&app, &mpv, &state.data_dir, json!(["sub-add", path, flag, title])).await?;
    Ok(path)
}

#[tauri::command]
pub async fn mpv_audio_filter(
    app: AppHandle,
    state: State<'_, AppState>,
    mpv: State<'_, MpvState>,
    mode: String,
    stretch: Option<f64>,
) -> Result<(), String> {
    let filter = AUDIO_FILTERS
        .iter()
        .find(|(name, _)| *name == mode)
        .map(|(_, filter)| *filter)
        .ok_or_else(|| "mpv_property_refused".to_owned())?;
    let chain = match stretch.filter(|factor| (0.9..=1.1).contains(factor) && (factor - 1.0).abs() > 1e-6) {
        Some(factor) => {
            let slowed = (STRETCH_RATE as f64 * factor).round() as u32;
            let speed = format!("lavfi=[aresample={STRETCH_RATE},asetrate={slowed},aresample={STRETCH_RATE}]");
            if filter.is_empty() { speed } else { format!("{speed},{filter}") }
        }
        None => filter.to_owned(),
    };
    send(&app, &mpv, &state.data_dir, json!(["set_property", "af", chain])).await.map(|_| ())
}

const STRETCH_RATE: u32 = 48_000;

const SHADERS_FOLDER_NAME: &str = "mpv-shaders";

const ANIME4K: &[(&str, &str)] = &[
    ("Anime4K_Clamp_Highlights.glsl", include_str!("anime4k/Anime4K_Clamp_Highlights.glsl")),
    ("Anime4K_Restore_CNN_M.glsl", include_str!("anime4k/Anime4K_Restore_CNN_M.glsl")),
    ("Anime4K_Restore_CNN_VL.glsl", include_str!("anime4k/Anime4K_Restore_CNN_VL.glsl")),
    ("Anime4K_Upscale_CNN_x2_S.glsl", include_str!("anime4k/Anime4K_Upscale_CNN_x2_S.glsl")),
    ("Anime4K_Upscale_CNN_x2_M.glsl", include_str!("anime4k/Anime4K_Upscale_CNN_x2_M.glsl")),
    ("Anime4K_Upscale_CNN_x2_VL.glsl", include_str!("anime4k/Anime4K_Upscale_CNN_x2_VL.glsl")),
    ("Anime4K_AutoDownscalePre_x2.glsl", include_str!("anime4k/Anime4K_AutoDownscalePre_x2.glsl")),
    ("Anime4K_AutoDownscalePre_x4.glsl", include_str!("anime4k/Anime4K_AutoDownscalePre_x4.glsl")),
];

const UPSCALE_NORMAL: &[&str] = &[
    "Anime4K_Clamp_Highlights.glsl",
    "Anime4K_Restore_CNN_M.glsl",
    "Anime4K_Upscale_CNN_x2_M.glsl",
    "Anime4K_AutoDownscalePre_x2.glsl",
    "Anime4K_AutoDownscalePre_x4.glsl",
    "Anime4K_Upscale_CNN_x2_S.glsl",
];

const UPSCALE_MAX: &[&str] = &[
    "Anime4K_Clamp_Highlights.glsl",
    "Anime4K_Restore_CNN_VL.glsl",
    "Anime4K_Upscale_CNN_x2_VL.glsl",
    "Anime4K_AutoDownscalePre_x2.glsl",
    "Anime4K_AutoDownscalePre_x4.glsl",
    "Anime4K_Upscale_CNN_x2_M.glsl",
];

fn upscale_chain(level: &str) -> Option<&'static [&'static str]> {
    match level {
        "off" => Some(&[]),
        "normal" => Some(UPSCALE_NORMAL),
        "max" => Some(UPSCALE_MAX),
        _ => None,
    }
}

async fn shader_paths(data_dir: &Path, names: &[&str]) -> Result<Vec<PathBuf>, String> {
    let folder = data_dir.join(SHADERS_FOLDER_NAME);
    tokio::fs::create_dir_all(&folder).await.map_err(|error| format!("mpv_shaders_failed: {error}"))?;
    let mut paths = Vec::with_capacity(names.len());
    for name in names {
        let (_, text) = ANIME4K.iter().find(|(file, _)| file == name).ok_or_else(|| "mpv_shaders_failed".to_owned())?;
        let path = folder.join(name);
        let current = tokio::fs::metadata(&path).await.map(|meta| meta.len()).ok();
        if current != Some(text.len() as u64) {
            tokio::fs::write(&path, text).await.map_err(|error| format!("mpv_shaders_failed: {error}"))?;
        }
        paths.push(path);
    }
    Ok(paths)
}

#[tauri::command]
pub async fn mpv_upscale(app: AppHandle, state: State<'_, AppState>, mpv: State<'_, MpvState>, level: String) -> Result<(), String> {
    let names = upscale_chain(&level).ok_or_else(|| "mpv_property_refused".to_owned())?;
    let paths = shader_paths(&state.data_dir, names).await?;
    send(&app, &mpv, &state.data_dir, json!(["change-list", "glsl-shaders", "clr", ""])).await?;
    for path in paths {
        send(&app, &mpv, &state.data_dir, json!(["change-list", "glsl-shaders", "append", path.to_string_lossy()])).await?;
    }
    tracing::info!("mpv: anime upscaling {level}");
    Ok(())
}

#[tauri::command]
pub async fn mpv_stats(
    app: AppHandle,
    state: State<'_, AppState>,
    mpv: State<'_, MpvState>,
    names: Option<Vec<String>>,
) -> Result<HashMap<String, Value>, String> {
    let mut stats = HashMap::new();
    let wanted = STATS_PROPERTIES.iter().filter(|name| names.as_ref().is_none_or(|names| names.iter().any(|asked| asked == *name)));
    for name in wanted {
        if let Ok(value) = send(&app, &mpv, &state.data_dir, json!(["get_property", name])).await {
            stats.insert((*name).to_owned(), value);
        }
    }
    Ok(stats)
}

pub fn screenshot_path(app: &AppHandle, label: &str, extension: &str) -> Result<PathBuf, String> {
    let folder = app
        .path()
        .picture_dir()
        .or_else(|_| app.path().download_dir())
        .map_err(|error| error.to_string())?
        .join(SCREENSHOT_FOLDER_NAME);
    std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    let safe: String = label
        .chars()
        .map(|c| if c.is_alphanumeric() || c == ' ' || c == '-' { c } else { '_' })
        .take(80)
        .collect::<String>()
        .trim()
        .to_owned();
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|time| time.as_millis()).unwrap_or(0);
    let name = if safe.is_empty() { format!("Kinuza {stamp}.{extension}") } else { format!("{safe} {stamp}.{extension}") };
    Ok(folder.join(name))
}

#[tauri::command]
pub async fn mpv_screenshot(app: AppHandle, state: State<'_, AppState>, mpv: State<'_, MpvState>, label: String) -> Result<String, String> {
    let path = screenshot_path(&app, &label, "png")?;
    send(&app, &mpv, &state.data_dir, json!(["screenshot-to-file", path.to_string_lossy(), "video"])).await?;
    #[cfg(target_os = "android")]
    crate::device::host(&app).save_to_gallery(&path.to_string_lossy()).await?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn mpv_quit(mpv: State<'_, MpvState>) -> Result<(), String> {
    shutdown(&mpv).await;
    Ok(())
}

pub async fn shutdown(mpv: &MpvState) {
    if let Some(player) = mpv.player.lock().await.take() {
        platform::stop(player).await;
    }
}

pub fn clear_subtitle_files(data_dir: &Path) {
    let _ = std::fs::remove_dir_all(data_dir.join(SUBTITLES_FOLDER_NAME));
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = "http://127.0.0.1:5000/token";

    fn allowed(command: Value) -> bool {
        let grants = FileGrants::default();
        allowed_command(command.as_array().unwrap(), BASE, &grants)
    }

    #[test]
    fn a_failed_sound_filter_is_noticed() {
        assert!(audio_filter_failed(&json!({ "event": "log-message", "prefix": "cplayer", "level": "error", "text": "Audio filter initialized failed!\n" })));
        assert!(!audio_filter_failed(&json!({ "event": "log-message", "prefix": "cplayer", "text": "Audio: no audio\n" })));
        assert!(!audio_filter_failed(&json!({ "event": "property-change", "name": "aid", "data": "Audio filter initialized failed" })));
    }

    #[test]
    fn plays_only_our_streams() {
        assert!(allowed(json!(["loadfile", format!("{BASE}/stream/abc/0"), "replace"])));
        assert!(!allowed(json!(["loadfile", "https://example.com/film.mkv", "replace"])));
        assert!(!allowed(json!(["loadfile", format!("{BASE}/stream/abc/0"), "replace", -1, "script=evil.lua"])));
        assert!(!allowed(json!(["loadfile", format!("{BASE}/stream/abc/0"), "insert-next"])));
    }

    #[test]
    fn refuses_running_programs() {
        assert!(!allowed(json!(["run", "cmd.exe", "/c", "calc"])));
        assert!(!allowed(json!(["subprocess", ["calc"]])));
        assert!(!allowed(json!(["load-script", "evil.lua"])));
        assert!(allowed(json!(["seek", 12.5, "absolute+exact"])));
        assert!(allowed(json!(["stop"])));
    }

    #[test]
    fn adds_sound_only_from_our_server() {
        assert!(allowed(json!(["audio-add", format!("{BASE}/stream/abc/3"), "select", "Voice"])));
        assert!(!allowed(json!(["audio-add", "https://example.com/voice.mka", "select"])));
    }

    #[test]
    fn adds_only_chosen_subtitles() {
        assert!(!allowed(json!(["sub-add", "C:\\secret.txt", "select"])));
    }
}
