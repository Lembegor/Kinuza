//! What a tablet gives a player and a desktop window does not. The interface calls these only on Android.
#![cfg_attr(not(target_os = "android"), allow(unused_variables))]

use tauri::AppHandle;

#[cfg(target_os = "android")]
pub(crate) fn host(app: &AppHandle) -> tauri::State<'_, tauri_plugin_kinuza_android::Host> {
    use tauri::Manager;
    app.state()
}

#[tauri::command]
pub fn device_fullscreen(app: AppHandle, on: bool) {
    #[cfg(target_os = "android")]
    host(&app).fullscreen(on);
}

/// Picture-in-picture in the shape of the film.
#[tauri::command]
pub fn device_mini(app: AppHandle, on: bool, width: u32, height: u32) {
    #[cfg(target_os = "android")]
    host(&app).mini(on, width.max(1), height.max(1));
}

/// Moves the volume or the brightness and answers with the new level, 0 to 1.
#[tauri::command]
pub async fn device_adjust(app: AppHandle, kind: String, change: f64) -> Result<Option<f64>, String> {
    #[cfg(target_os = "android")]
    if change.is_finite() && matches!(kind.as_str(), "volume" | "brightness") {
        return Ok(host(&app).adjust(&kind, change).await);
    }
    Ok(None)
}

/// Folders for downloads: Android lets an app fill only its own, in the tablet's memory and on each SD card.
#[tauri::command]
pub async fn device_storages(app: AppHandle) -> Result<Vec<serde_json::Value>, String> {
    #[cfg(target_os = "android")]
    return Ok(host(&app).storages().await.into_iter().filter_map(|storage| serde_json::to_value(storage).ok()).collect());
    #[cfg(not(target_os = "android"))]
    Ok(Vec::new())
}

/// The sides of the window under Android's bars, in the page's pixels.
#[tauri::command]
pub async fn device_insets(app: AppHandle) -> Option<serde_json::Value> {
    #[cfg(target_os = "android")]
    return host(&app).insets().await;
    #[cfg(not(target_os = "android"))]
    None
}

#[tauri::command]
pub fn device_wifi_only(on: bool) {
    #[cfg(target_os = "android")]
    crate::android::set_wifi_only(on);
}

/// Which films the tablet's own decoder may show in place of mpv: "off", "large" (HDR and more than the screen has) or "all".
#[tauri::command]
pub fn device_system_picture(films: String) {
    #[cfg(target_os = "android")]
    crate::mpv::set_system_picture(&films);
}

/// Back on the first page: the app goes to the background and its downloads go on.
#[tauri::command]
pub fn device_leave(app: AppHandle) {
    #[cfg(target_os = "android")]
    host(&app).leave();
}
