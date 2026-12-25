package com.lembegor.kinuza.host

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Color
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * The tracker's pages in a web view of their own, over the interface. It is out of sight while Kinuza searches and shown
 * for signing in or a "are you human" check. Cookies are the app's, so the sign-in is kept like on the desktop.
 */
class ForumView(private val activity: Activity, private val parent: ViewGroup) {
    private var page: WebView? = null
    /** Back should walk the pages the person opened, not the ones Kinuza visited out of sight before. */
    private var forgetPages = false

    val shown: Boolean get() = page?.visibility == View.VISIBLE

    @SuppressLint("SetJavaScriptEnabled")
    fun open(address: String) {
        val view = page ?: WebView(activity).also {
            it.settings.javaScriptEnabled = true
            it.settings.domStorageEnabled = true
            it.settings.useWideViewPort = true
            it.settings.loadWithOverviewMode = true
            it.settings.builtInZoomControls = true
            it.settings.displayZoomControls = false
            it.setBackgroundColor(Color.WHITE)
            // Links stay here instead of opening a browser.
            it.webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView, url: String) {
                    if (!forgetPages || url == BLANK) return
                    forgetPages = false
                    view.clearHistory()
                }
            }
            // Invisible, not gone: a view without a size would lay the page out for a zero-wide screen.
            it.visibility = View.INVISIBLE
            ViewCompat.setOnApplyWindowInsetsListener(it) { view, insets ->
                val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
                (view.layoutParams as FrameLayout.LayoutParams).setMargins(bars.left, bars.top, bars.right, bars.bottom)
                view.requestLayout()
                insets
            }
            parent.addView(it, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            page = it
        }
        forgetPages = true
        view.loadUrl(address)
    }

    fun show(on: Boolean) {
        val view = page ?: return
        view.visibility = if (on) View.VISIBLE else View.INVISIBLE
        if (on) view.requestFocus()
    }

    fun run(script: String, answer: (String) -> Unit) {
        val view = page ?: return answer("null")
        view.evaluateJavascript(script) { answer(it ?: "null") }
    }

    /** A page back while there is one; false when Back should close the forum. */
    fun back(): Boolean {
        val view = page ?: return false
        if (!view.canGoBack()) return false
        view.goBack()
        return true
    }

    fun close() {
        page?.let {
            parent.removeView(it)
            it.destroy()
        }
        page = null
    }

    private companion object {
        const val BLANK = "about:blank"
    }
}
