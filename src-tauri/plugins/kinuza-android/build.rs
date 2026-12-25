fn main() {
    // Only Rust calls the plugin, so the web page gets no commands and needs no permissions.
    tauri_plugin::Builder::new(&[]).android_path("android").build();
}
