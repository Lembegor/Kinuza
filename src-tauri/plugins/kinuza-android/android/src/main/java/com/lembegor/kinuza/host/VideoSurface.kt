package com.lembegor.kinuza.host

import android.app.Activity
import android.content.res.Configuration
import android.graphics.PixelFormat
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout

/**
 * mpv's picture: a surface of its own under the web view. The system composes it apart from the interface, so frames
 * reach the display without passing through the web page.
 */
class VideoSurface(private val activity: Activity) : SurfaceView(activity), SurfaceHolder.Callback {
    private var fps = 0f

    init {
        layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        visibility = View.GONE
        // The interface above takes every touch.
        isClickable = false
        isFocusable = false
        holder.addCallback(this)
        // Above the surface of SystemPicture, and still below the page.
        setZOrderMediaOverlay(true)
    }

    /** With [on], mpv only draws subtitles, and the film shows through from the surface below. */
    fun overlay(on: Boolean) {
        holder.setFormat(if (on) PixelFormat.TRANSLUCENT else PixelFormat.OPAQUE)
    }

    fun place(x: Int, y: Int, width: Int, height: Int) {
        if (activity.isInPictureInPictureMode) return
        move(x, y, width, height)
    }

    /** The small window is all picture, and the page hears of its size too late to place it. */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (activity.isInPictureInPictureMode) move(0, 0, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    }

    private fun move(x: Int, y: Int, width: Int, height: Int) {
        val params = layoutParams as FrameLayout.LayoutParams
        if (params.leftMargin == x && params.topMargin == y && params.width == width && params.height == height) return
        params.leftMargin = x
        params.topMargin = y
        params.width = width
        params.height = height
        layoutParams = params
    }

    /** Asks the display for a rate the film divides into evenly; 0 gives the choice back to the system. */
    fun setFrameRate(value: Float) {
        fps = value
        applyFrameRate()
    }

    private fun applyFrameRate() = SystemPicture.applyFrameRate(holder.surface, fps, display)

    override fun surfaceCreated(holder: SurfaceHolder) {
        nativeCreated(holder.surface)
        applyFrameRate()
    }

    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = nativeChanged(width, height)

    /** Returns only when mpv has let go of the surface: Android frees it right after. */
    override fun surfaceDestroyed(holder: SurfaceHolder) = nativeDestroyed()

    private external fun nativeCreated(surface: Surface)
    private external fun nativeChanged(width: Int, height: Int)
    private external fun nativeDestroyed()
}
