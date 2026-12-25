//! Android has no tray: the command stays so the interface can call it on every platform.

use serde::Deserialize;

#[derive(Deserialize)]
#[allow(dead_code)]
pub struct TrayLabels {
    open: String,
    quit: String,
    tooltip: String,
}

#[tauri::command]
pub fn tray_configure(enabled: bool, labels: TrayLabels) -> Result<(), String> {
    let _ = (enabled, labels);
    Ok(())
}
