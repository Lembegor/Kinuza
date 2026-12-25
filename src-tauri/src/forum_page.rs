//! The tracker's page on Android (ForumView.kt), with the calls of a Tauri window that rutracker.rs uses, so everything
//! above it is the same code on every platform.

use std::sync::Mutex;

use tauri::{async_runtime::spawn, AppHandle, Url};

use crate::device::host;

type OnClosed = Box<dyn Fn() + Send>;

static ON_CLOSED: Mutex<Option<OnClosed>> = Mutex::new(None);

#[derive(Clone)]
pub struct ForumPage(AppHandle);

impl ForumPage {
    pub fn open(app: &AppHandle, url: &Url, on_closed: impl Fn() + Send + 'static) -> Self {
        if let Ok(mut slot) = ON_CLOSED.lock() {
            *slot = Some(Box::new(on_closed));
        }
        host(app).forum_open(url.as_str());
        Self(app.clone())
    }

    pub fn navigate(&self, url: Url) -> Result<(), String> {
        host(&self.0).forum_open(url.as_str());
        Ok(())
    }

    pub fn eval(&self, script: &str) -> Result<(), String> {
        self.eval_with_callback(script, |_| {})
    }

    pub fn eval_with_callback(&self, script: &str, answer: impl Fn(String) + Send + 'static) -> Result<(), String> {
        let (app, script) = (self.0.clone(), script.to_owned());
        spawn(async move {
            if let Some(raw) = host(&app).forum_eval(&script).await {
                answer(raw);
            }
        });
        Ok(())
    }

    pub fn show(&self) -> Result<(), String> {
        host(&self.0).forum_show(true);
        Ok(())
    }

    pub fn hide(&self) -> Result<(), String> {
        host(&self.0).forum_show(false);
        Ok(())
    }

    /// Showing the page focuses it.
    pub fn set_focus(&self) -> Result<(), String> {
        Ok(())
    }

    pub fn destroy(&self) -> Result<(), String> {
        host(&self.0).forum_close();
        Ok(())
    }

    /// The page shares its cookies with the main window, which is the one Tauri can read them from.
    pub fn cookies_for_url(&self, url: Url) -> tauri::Result<Vec<tauri::webview::Cookie<'static>>> {
        use tauri::Manager;
        self.0.get_webview_window("main").ok_or(tauri::Error::WindowNotFound)?.cookies_for_url(url)
    }
}

/// The person closed the page with Back.
#[no_mangle]
pub extern "system" fn Java_com_lembegor_kinuza_host_HostPlugin_nativeForumClosed<'local>(
    _env: jni::EnvUnowned<'local>,
    _plugin: jni::objects::JObject<'local>,
) {
    if let Some(on_closed) = ON_CLOSED.lock().ok().and_then(|mut slot| slot.take()) {
        on_closed();
    }
}
