package com.lembegor.kinuza

import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.view.ViewGroup
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  // The page decides what Back does (src/lib/backButton.ts), through Tauri's own back button event.
  override val handleBackNavigation = false
  private var page: WebView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    if (used && !intent.getBooleanExtra(RestartActivity.AGAIN, false)) {
      // The last window is still closing, and this process goes with it (see onDestroy).
      startActivity(Intent(intent).setClass(this, RestartActivity::class.java).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      // Finished first, or Android would bring this window back in the new process, next to the one opened there.
      finish()
      Process.killProcess(Process.myPid())
    }
    used = true
    // Kinuza is dark whatever theme the tablet has, so the clock and the battery are always light.
    val bars = SystemBarStyle.dark(Color.TRANSPARENT)
    enableEdgeToEdge(bars, bars)
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    page = webView
    // An edge-to-edge window does not shrink for the keyboard by itself, so the page would end up under it.
    ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
      val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      val params = view.layoutParams as? ViewGroup.MarginLayoutParams
      if (params != null && params.bottomMargin != keyboard) {
        params.bottomMargin = keyboard
        view.layoutParams = params
      }
      webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('kinuza-insets'))", null)
      ViewCompat.onApplyWindowInsets(view, insets)
    }
  }

  /**
   * Tauri ends with its last window, but takes seconds to. Everything is saved by now (src/lib/lifecycle.ts), so the
   * process goes sooner. Not at once: often it is a new window that has Android destroy the old one, and that window needs
   * the time to notice and restart (see onCreate).
   */
  override fun onDestroy() {
    super.onDestroy()
    Handler(Looper.getMainLooper()).postDelayed({ Process.killProcess(Process.myPid()) }, NEW_WINDOW_MS)
  }

  override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
    super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
    // WryActivity pauses the web view with the activity, but the small window still needs its player running.
    if (isInPictureInPictureMode) page?.onResume()
    page?.evaluateJavascript("window.dispatchEvent(new CustomEvent('kinuza-mini', { detail: $isInPictureInPictureMode }))", null)
  }

  private companion object {
    /** Tauri runs one window per process. */
    var used = false
    const val NEW_WINDOW_MS = 1000L
  }
}
