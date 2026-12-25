//! The system media session on Android (PlaybackSession.kt). The commands and events match media_keys.rs.

use std::sync::OnceLock;

use jni::{
    objects::{JObject, JString},
    sys::jdouble,
    EnvUnowned,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::device::host;

const EVENT_NAME: &str = "media-key";
const ACTIONS: &[&str] = &["play", "pause", "next", "stop", "seekBy", "seekTo"];

static APP: OnceLock<AppHandle> = OnceLock::new();

#[derive(Default)]
pub struct MediaKeys;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct MediaKeyEvent {
    action: String,
    seconds: Option<f64>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    title: String,
    subtitle: String,
    cover_url: Option<String>,
    duration: f64,
}

#[tauri::command]
pub async fn media_session_start(app: AppHandle, now: NowPlaying) -> Result<(), String> {
    let _ = APP.set(app.clone());
    host(&app).session_start(serde_json::to_value(now).map_err(|error| error.to_string())?);
    Ok(())
}

#[tauri::command]
pub async fn media_session_state(app: AppHandle, playing: bool, position: f64) -> Result<(), String> {
    host(&app).session_state(playing, if position.is_finite() { position.max(0.0) } else { 0.0 });
    Ok(())
}

#[tauri::command]
pub async fn media_session_stop(app: AppHandle) -> Result<(), String> {
    host(&app).session_stop();
    Ok(())
}

#[no_mangle]
pub extern "system" fn Java_com_lembegor_kinuza_host_PlaybackSession_nativeKey<'local>(
    mut env: EnvUnowned<'local>,
    _session: JObject<'local>,
    action: JString<'local>,
    seconds: jdouble,
) {
    let _ = env
        .with_env(|_env| -> Result<(), jni::errors::Error> {
            let action = action.to_string();
            if let (Some(app), true) = (APP.get(), ACTIONS.contains(&action.as_str())) {
                let seconds = action.starts_with("seek").then_some(seconds);
                let _ = app.emit(EVENT_NAME, MediaKeyEvent { action, seconds });
            }
            Ok(())
        })
        .into_outcome();
}
