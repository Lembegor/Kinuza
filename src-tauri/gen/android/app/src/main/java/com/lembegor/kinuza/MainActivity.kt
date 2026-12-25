package com.lembegor.kinuza

import android.content.res.Configuration
import android.graphics.Color
import android.os.Bundle
import android.view.ViewGroup
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  // The page decides what Back closes (src/lib/backButton.ts); the default would only walk the web history.
  override val handleBackNavigation = false
  private var page: WebView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    // Kinuza is dark whatever theme the tablet has, so the clock and the battery are always light.
    val bars = SystemBarStyle.dark(Color.TRANSPARENT)
    enableEdgeToEdge(bars, bars)
    super.onCreate(savedInstanceState)
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val view = page ?: return leave()
        view.evaluateJavascript("window.__kinuzaBack ? window.__kinuzaBack() : false") { handled -> if (handled != "true") leave() }
      }
    })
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
      ViewCompat.onApplyWindowInsets(view, insets)
    }
  }

  /** Home, not the end: downloads and the page stay as they are. */
  private fun leave() {
    moveTaskToBack(true)
  }

  override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
    super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
    // WryActivity pauses the web view with the activity, but the small window still needs its player running.
    if (isInPictureInPictureMode) page?.onResume()
    page?.evaluateJavascript("window.dispatchEvent(new CustomEvent('kinuza-mini', { detail: $isInPictureInPictureMode }))", null)
  }
}
