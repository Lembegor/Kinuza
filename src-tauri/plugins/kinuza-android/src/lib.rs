//! Calls into Kotlin (android/src/main/java/com/lembegor/kinuza/host). The page never talks to it directly: Kinuza's own
//! commands do, so the interface stays the same on every platform.
#![cfg(target_os = "android")]

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{
    plugin::{Builder, PluginHandle, TauriPlugin},
    Manager, Wry,
};
use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};

/// `orders` carries the calls nobody waits for, so they reach Kotlin in the order they were made: a page has to be open
/// before it can be shown.
pub struct Host {
    handle: PluginHandle<Wry>,
    orders: UnboundedSender<(&'static str, Value)>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Display {
    pub refresh_rate: f64,
    pub hdr_types: Vec<i32>,
    /// For testing: the system shows every film it can (SystemPicture.forced).
    pub any_film: bool,
}

/// A folder films can be downloaded to without any permission.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Storage {
    pub path: String,
    pub removable: bool,
}

impl Host {
    fn new(handle: PluginHandle<Wry>) -> Self {
        let (orders, mut queue) = unbounded_channel::<(&'static str, Value)>();
        let kotlin = handle.clone();
        tauri::async_runtime::spawn(async move {
            while let Some((command, payload)) = queue.recv().await {
                if let Err(error) = kotlin.run_mobile_plugin_async::<Value>(command, payload).await {
                    tracing::warn!("android: {command} failed: {error}");
                }
            }
        });
        Self { handle, orders }
    }

    fn tell(&self, command: &'static str, payload: Value) {
        let _ = self.orders.send((command, payload));
    }

    pub fn show_video(&self, shown: bool) {
        self.tell("showVideo", json!({ "shown": shown }));
    }

    pub fn place_video(&self, [x, y, width, height]: [i32; 4]) {
        self.tell("placeVideo", json!({ "x": x, "y": y, "width": width, "height": height }));
    }

    pub fn picture_open(&self, address: &str) {
        self.tell("pictureOpen", json!({ "address": address }));
    }

    pub fn picture_seek(&self, at: f64, number: i64) {
        self.tell("pictureSeek", json!({ "at": at, "number": number }));
    }

    pub fn picture_run(&self, on: bool) {
        self.tell("pictureRun", json!({ "on": on }));
    }

    pub fn picture_speed(&self, speed: f64) {
        self.tell("pictureSpeed", json!({ "speed": speed }));
    }

    pub fn picture_shape(&self, zoom: f64, aspect: f64) {
        self.tell("pictureShape", json!({ "zoom": zoom, "aspect": aspect }));
    }

    pub fn picture_styled(&self, on: bool) {
        self.tell("pictureStyled", json!({ "on": on }));
    }

    pub fn picture_close(&self) {
        self.tell("pictureClose", json!({}));
    }

    /// Writes the frame on the screen to a PNG file.
    pub async fn picture_save(&self, path: &str) -> Result<(), String> {
        self.ask("pictureSave", json!({ "address": path })).await.map(|_| ())
    }

    /// Whether the tablet's hardware shows this video at its full rate.
    pub async fn picture_decodes(&self, codec: &str, ten_bit: bool, width: u64, height: u64, fps: f64, dolby_vision: u64) -> bool {
        let video = json!({ "codec": codec, "tenBit": ten_bit, "width": width, "height": height, "fps": fps, "dolbyVision": dolby_vision });
        self.ask("pictureDecodes", video).await.ok().and_then(|yes| yes.as_bool()).unwrap_or(false)
    }

    pub fn frame_rate(&self, fps: f64) {
        self.tell("frameRate", json!({ "fps": fps }));
    }

    pub fn keep_awake(&self, on: bool) {
        self.tell("keepAwake", json!({ "on": on }));
    }

    pub fn fullscreen(&self, on: bool) {
        self.tell("fullscreen", json!({ "on": on }));
    }

    /// Commands that work with files answer with `value` or fail with a reason.
    async fn ask(&self, command: &str, payload: Value) -> Result<Value, String> {
        let mut answer: Value = self.handle.run_mobile_plugin_async(command, payload).await.map_err(|error| error.to_string())?;
        Ok(answer.get_mut("value").map(Value::take).unwrap_or_default())
    }

    /// The link or file that opened the app, once.
    pub async fn take_launch(&self) -> Option<String> {
        self.ask("takeLaunch", json!({})).await.ok()?.as_str().map(str::to_owned)
    }

    /// Copies a `content://` document into the app and returns its path.
    pub async fn import_file(&self, address: &str) -> Result<String, String> {
        self.ask("importFile", json!({ "address": address })).await?.as_str().map(str::to_owned).ok_or_else(|| "no path".to_owned())
    }

    pub async fn write_file(&self, address: &str, text: &str) -> Result<(), String> {
        self.ask("writeFile", json!({ "address": address, "text": text })).await.map(|_| ())
    }

    pub async fn save_to_gallery(&self, path: &str) -> Result<(), String> {
        self.ask("saveToGallery", json!({ "address": path })).await.map(|_| ())
    }

    /// Shows what downloads, or nothing at `count` 0, and tells whether the network is metered.
    pub async fn downloads(&self, count: usize, title: &str, text: &str, progress: u32) -> bool {
        let shown = json!({ "count": count, "title": title, "text": text, "progress": progress });
        self.ask("downloads", shown).await.ok().and_then(|metered| metered.as_bool()).unwrap_or(false)
    }

    pub fn forum_open(&self, address: &str) {
        self.tell("forumOpen", json!({ "address": address }));
    }

    pub fn forum_show(&self, on: bool) {
        self.tell("forumShow", json!({ "on": on }));
    }

    /// What the script returned, as JSON text.
    pub async fn forum_eval(&self, script: &str) -> Option<String> {
        self.ask("forumEval", json!({ "text": script })).await.ok()?.as_str().map(str::to_owned)
    }

    pub fn forum_close(&self) {
        self.tell("forumClose", json!({}));
    }

    pub async fn storages(&self) -> Vec<Storage> {
        self.ask("storages", json!({})).await.ok().and_then(|list| serde_json::from_value(list).ok()).unwrap_or_default()
    }

    /// The new level, 0 to 1.
    pub async fn insets(&self) -> Option<Value> {
        self.handle.run_mobile_plugin_async("insets", ()).await.ok()
    }

    pub async fn adjust(&self, kind: &str, change: f64) -> Option<f64> {
        let answer: Value = self.handle.run_mobile_plugin_async("adjust", json!({ "kind": kind, "change": change })).await.ok()?;
        answer.get("level")?.as_f64()
    }

    pub fn session_start(&self, now: Value) {
        self.tell("sessionStart", now);
    }

    pub fn session_state(&self, playing: bool, position: f64) {
        self.tell("sessionState", json!({ "playing": playing, "position": position }));
    }

    pub fn session_stop(&self) {
        self.tell("sessionStop", json!({}));
    }

    pub fn leave(&self) {
        self.tell("leave", json!({}));
    }

    pub fn mini(&self, on: bool, width: u32, height: u32) {
        self.tell("mini", json!({ "on": on, "width": width, "height": height }));
    }

    pub async fn display(&self) -> Display {
        self.handle.run_mobile_plugin_async("display", json!({})).await.unwrap_or_default()
    }
}

pub fn init() -> TauriPlugin<Wry> {
    Builder::new("kinuza-android")
        .setup(|app, api| {
            let handle = api.register_android_plugin("com.lembegor.kinuza.host", "HostPlugin")?;
            app.manage(Host::new(handle));
            Ok(())
        })
        .build()
}
