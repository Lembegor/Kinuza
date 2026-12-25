//! What only the Android build needs: handing the Java side to crates that cannot find it themselves.

use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    OnceLock,
};

use jni::{
    jni_sig, jni_str,
    objects::{JObject, JString},
    EnvUnowned, JavaVM,
};
use tauri::{AppHandle, Emitter, Manager};

use crate::launch::LaunchRequest;

static APP: OnceLock<AppHandle> = OnceLock::new();

/// Android gives a process no home and no temporary folder, and libraries (the DHT among them) look for both.
pub fn prepare_folders(app: &AppHandle) -> tauri::Result<()> {
    let _ = APP.set(app.clone());
    std::env::set_var("HOME", app.path().app_data_dir()?);
    std::env::set_var("TMPDIR", app.path().app_cache_dir()?);
    Ok(())
}

static LIBRARIES: OnceLock<PathBuf> = OnceLock::new();

/// Where Android unpacked the libraries of the APK, the only place it lets an app run programs from.
pub fn library_folder() -> Option<&'static PathBuf> {
    LIBRARIES.get()
}

/// The torrent engine and its trackers check certificates through Android's own verifier, which has to be given the
/// Java VM and the app context before the first connection.
pub fn init() -> Result<(), jni::errors::Error> {
    let context = ndk_context::android_context();
    // Tao puts both pointers in ndk-context before the app starts and keeps them for the life of the process.
    let vm = unsafe { JavaVM::from_raw(context.vm().cast()) };
    vm.attach_current_thread(|env| {
        let app = unsafe { JObject::from_raw(env, context.context().cast()) };
        let info = env.call_method(&app, jni_str!("getApplicationInfo"), jni_sig!("()Landroid/content/pm/ApplicationInfo;"), &[])?.l()?;
        let folder = env.get_field(&info, jni_str!("nativeLibraryDir"), jni_sig!("Ljava/lang/String;"))?.l()?;
        let folder = env.cast_local::<JString>(folder)?.to_string();
        // The ffmpeg program finds the FFmpeg libraries next to it through this.
        std::env::set_var("LD_LIBRARY_PATH", &folder);
        let _ = LIBRARIES.set(PathBuf::from(folder));
        rustls_platform_verifier::android::init_with_env(env, app)
    })
}

/// Files come as `content://` addresses; everything after this point works with paths.
pub async fn readable_path(app: &AppHandle, address: &str) -> Result<String, String> {
    if address.starts_with("content:") {
        return crate::device::host(app).import_file(address).await;
    }
    Ok(address.to_owned())
}

/// The link or file another app opened Kinuza with.
pub async fn take_launch(app: &AppHandle) -> Option<LaunchRequest> {
    let address = crate::device::host(app).take_launch().await?;
    match readable_path(app, &address).await {
        Ok(value) => crate::launch::from_args([value]),
        Err(error) => {
            tracing::warn!("launch: could not read the opened file: {error}");
            None
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_com_lembegor_kinuza_host_HostPlugin_nativeOpened<'local>(_env: EnvUnowned<'local>, _plugin: JObject<'local>) {
    let Some(app) = APP.get() else { return };
    tauri::async_runtime::spawn(async move {
        if let Some(request) = take_launch(app).await {
            let _ = app.emit(crate::launch::LAUNCH_EVENT, request);
        }
    });
}

const HELD_FILE_NAME: &str = "waiting-for-wifi.json";
const DOWNLOADS_EVERY: std::time::Duration = std::time::Duration::from_secs(3);

static WIFI_ONLY: AtomicBool = AtomicBool::new(true);

pub fn set_wifi_only(on: bool) {
    WIFI_ONLY.store(on, Ordering::Relaxed);
}

/// What waits for Wi-Fi. It is on disk because the engine keeps these torrents paused, and Android may end Kinuza meanwhile.
struct Held {
    file: PathBuf,
    torrents: Vec<String>,
}

impl Held {
    fn load(file: PathBuf) -> Self {
        let torrents = std::fs::read_to_string(&file).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
        Self { file, torrents }
    }

    fn add(&mut self, info_hash: &str) {
        if self.torrents.iter().any(|held| held == info_hash) {
            return;
        }
        self.torrents.push(info_hash.to_owned());
        let saved = serde_json::to_string(&self.torrents).map_err(std::io::Error::from).and_then(|text| std::fs::write(&self.file, text));
        if let Err(error) = saved {
            tracing::warn!("android: could not note what waits for Wi-Fi: {error}");
        }
    }

    fn take(&mut self) -> Vec<String> {
        if !self.torrents.is_empty() {
            let _ = std::fs::remove_file(&self.file);
        }
        std::mem::take(&mut self.torrents)
    }
}

/// Keeps the download service in step with the engine, and holds downloads and seeding back while the network is metered.
/// Watching is never held back: the user asked for that film now.
pub fn watch_downloads(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut held = Held::load(app.state::<crate::AppState>().data_dir.join(HELD_FILE_NAME));
        loop {
            tokio::time::sleep(DOWNLOADS_EVERY).await;
            let engine = &app.state::<crate::AppState>().engine;
            let running = engine.background_torrents();
            let downloads: Vec<_> = running.iter().filter(|torrent| !torrent.finished).collect();
            let (done, total) = downloads.iter().fold((0, 0), |(done, total), torrent| (done + torrent.progress_bytes, total + torrent.total_bytes));
            let speed: f64 = downloads.iter().map(|torrent| torrent.download_speed).sum();
            let progress = if total > 0 { (done * 100 / total) as u32 } else { 0 };
            let title = match downloads.as_slice() {
                [one] => one.name.clone(),
                many => format!("Kinuza · {}", many.len()),
            };
            let text = format!("{progress}% · {:.1} MB/s", speed / 1_048_576.0);
            let metered = crate::device::host(&app).downloads(downloads.len(), &title, &text, progress).await;

            if metered && WIFI_ONLY.load(Ordering::Relaxed) {
                for torrent in &running {
                    if engine.pause(&torrent.info_hash).await.is_ok() {
                        tracing::info!("android: {} waits for Wi-Fi", &torrent.info_hash[..8]);
                        held.add(&torrent.info_hash);
                    }
                }
            } else {
                for info_hash in held.take() {
                    let _ = engine.resume(&info_hash).await;
                }
            }
        }
    });
}

/// The pause button of the notification.
#[no_mangle]
pub extern "system" fn Java_com_lembegor_kinuza_host_DownloadService_nativePause<'local>(_env: EnvUnowned<'local>, _service: JObject<'local>) {
    let Some(app) = APP.get() else { return };
    tauri::async_runtime::spawn(async move {
        let engine = &app.state::<crate::AppState>().engine;
        for torrent in engine.background_torrents().iter().filter(|torrent| !torrent.finished) {
            let _ = engine.pause(&torrent.info_hash).await;
        }
    });
}
