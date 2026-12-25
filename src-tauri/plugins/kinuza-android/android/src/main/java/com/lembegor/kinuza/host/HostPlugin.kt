package com.lembegor.kinuza.host

import android.Manifest
import android.app.Activity
import android.app.PictureInPictureParams
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioManager
import android.net.ConnectivityManager
import android.os.Build
import android.os.Environment
import android.provider.Settings
import android.util.Rational
import android.view.Display
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.util.concurrent.Executors

@InvokeArg
class ShownArgs { var shown: Boolean = false }

@InvokeArg
class OnArgs { var on: Boolean = false }

@InvokeArg
class PlaceArgs {
    var x: Int = 0
    var y: Int = 0
    var width: Int = 1
    var height: Int = 1
}

@InvokeArg
class FrameRateArgs { var fps: Float = 0f }

@InvokeArg
class AdjustArgs {
    lateinit var kind: String
    var change: Float = 0f
}

@InvokeArg
class NowPlayingArgs {
    var title: String = ""
    var subtitle: String = ""
    var coverUrl: String? = null
    var duration: Double = 0.0
}

@InvokeArg
class StateArgs {
    var playing: Boolean = false
    var position: Double = 0.0
}

@InvokeArg
class DownloadsArgs {
    var count: Int = 0
    var title: String = ""
    var text: String = ""
    var progress: Int = 0
}

@InvokeArg
class FileArgs {
    var address: String = ""
    var text: String = ""
}

@InvokeArg
class MiniArgs {
    var on: Boolean = false
    var width: Int = 16
    var height: Int = 9
}

/** What Kinuza's Rust side asks of Android. Tauri runs every command on the main thread. */
@TauriPlugin
class HostPlugin(private val activity: Activity) : Plugin(activity) {
    private lateinit var webView: WebView
    private var video: VideoSurface? = null
    private val playback = PlaybackSession(activity)
    private val audio = activity.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    // Tablets have some 15 volume steps, so a slow swipe has to add up between them.
    private var volume = -1f

    private val files = Files(activity)
    private val disk = Executors.newSingleThreadExecutor()
    private var launch: String? = null
    private var askedToNotify = false

    override fun load(webView: WebView) {
        this.webView = webView
        disk.execute { files.forget() }
        launch = addressOf(activity.intent)
    }

    override fun onNewIntent(intent: Intent) {
        val address = addressOf(intent) ?: return
        launch = address
        nativeOpened()
    }

    private fun addressOf(intent: Intent?): String? = intent?.takeIf { it.action == Intent.ACTION_VIEW }?.dataString

    private var forum: ForumView? = null
    private val leaveForum = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            if (forum?.back() == true) return
            closeForum()
            nativeForumClosed()
        }
    }

    private fun closeForum() {
        leaveForum.isEnabled = false
        forum?.close()
        forum = null
    }

    private external fun nativeForumClosed()

    @Command
    fun forumOpen(invoke: Invoke) {
        val view = forum ?: ForumView(activity, webView.parent as ViewGroup).also {
            forum = it
            // Added last, so it hears Back before the page of Kinuza does.
            (activity as AppCompatActivity).onBackPressedDispatcher.addCallback(leaveForum)
        }
        view.open(invoke.parseArgs(FileArgs::class.java).address)
        invoke.resolve()
    }

    @Command
    fun forumShow(invoke: Invoke) {
        val on = invoke.parseArgs(OnArgs::class.java).on
        forum?.show(on)
        leaveForum.isEnabled = on && forum != null
        invoke.resolve()
    }

    @Command
    fun forumEval(invoke: Invoke) {
        val script = invoke.parseArgs(FileArgs::class.java).text
        val answer = { raw: String -> invoke.resolve(JSObject().apply { put("value", raw) }) }
        forum?.run(script, answer) ?: answer("null")
    }

    @Command
    fun forumClose(invoke: Invoke) {
        closeForum()
        invoke.resolve()
    }

    /** A link or file that opened Kinuza; Rust takes it once. */
    @Command
    fun takeLaunch(invoke: Invoke) {
        val answer = JSObject()
        answer.put("value", launch)
        launch = null
        invoke.resolve(answer)
    }

    private external fun nativeOpened()

    private fun onDisk(invoke: Invoke, work: () -> JSObject) = disk.execute {
        runCatching(work).fold({ invoke.resolve(it) }, { invoke.reject(it.message ?: "failed") })
    }

    @Command
    fun importFile(invoke: Invoke) {
        val args = invoke.parseArgs(FileArgs::class.java)
        onDisk(invoke) { JSObject().apply { put("value", files.import(args.address)) } }
    }

    @Command
    fun writeFile(invoke: Invoke) {
        val args = invoke.parseArgs(FileArgs::class.java)
        onDisk(invoke) {
            files.write(args.address, args.text)
            JSObject()
        }
    }

    @Command
    fun saveToGallery(invoke: Invoke) {
        val args = invoke.parseArgs(FileArgs::class.java)
        onDisk(invoke) {
            files.saveToGallery(args.address)
            JSObject()
        }
    }

    /** Shows the running downloads, or ends the service when there are none; answers whether the network is a metered one. */
    @Command
    fun downloads(invoke: Invoke) {
        val args = invoke.parseArgs(DownloadsArgs::class.java)
        if (args.count > 0) {
            if (!askedToNotify && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), NOTIFY_REQUEST)
            }
            askedToNotify = true
            DownloadService.show(activity.applicationContext, args.title, args.text, args.progress)
        } else {
            DownloadService.hide(activity.applicationContext)
        }
        val network = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        invoke.resolve(JSObject().apply { put("value", network.activeNetwork != null && network.isActiveNetworkMetered) })
    }

    /** The folders Kinuza may fill without asking: one in the tablet's memory and one on each SD card. */
    @Command
    fun storages(invoke: Invoke) {
        val list = JSArray()
        for (folder in activity.getExternalFilesDirs(Environment.DIRECTORY_MOVIES).filterNotNull()) {
            list.put(JSObject().apply {
                put("path", folder.absolutePath)
                put("removable", Environment.isExternalStorageRemovable(folder))
            })
        }
        invoke.resolve(JSObject().apply { put("value", list) })
    }

    /** Made on first use: when plugins load, the web view is not in the window yet. */
    private fun video(): VideoSurface? {
        video?.let { return it }
        val parent = webView.parent as? ViewGroup ?: return null
        return VideoSurface(activity).also {
            parent.addView(it, 0)
            video = it
        }
    }

    @Command
    fun showVideo(invoke: Invoke) {
        val shown = invoke.parseArgs(ShownArgs::class.java).shown
        if (shown) video()?.visibility = View.VISIBLE else video?.visibility = View.GONE
        invoke.resolve()
    }

    @Command
    fun placeVideo(invoke: Invoke) {
        val args = invoke.parseArgs(PlaceArgs::class.java)
        video?.place(args.x, args.y, args.width, args.height)
        invoke.resolve()
    }

    @Command
    fun frameRate(invoke: Invoke) {
        video?.setFrameRate(invoke.parseArgs(FrameRateArgs::class.java).fps)
        invoke.resolve()
    }

    @Command
    fun keepAwake(invoke: Invoke) {
        val flag = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
        if (invoke.parseArgs(OnArgs::class.java).on) activity.window.addFlags(flag) else activity.window.clearFlags(flag)
        invoke.resolve()
    }

    @Command
    fun fullscreen(invoke: Invoke) {
        val bars = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
        if (invoke.parseArgs(OnArgs::class.java).on) {
            bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            bars.hide(WindowInsetsCompat.Type.systemBars())
        } else {
            bars.show(WindowInsetsCompat.Type.systemBars())
        }
        invoke.resolve()
    }

    /** Moves the tablet's own volume or this window's brightness and answers with the new level, 0 to 1. */
    @Command
    fun adjust(invoke: Invoke) {
        val args = invoke.parseArgs(AdjustArgs::class.java)
        val level = if (args.kind == "volume") adjustVolume(args.change) else adjustBrightness(args.change)
        val answer = JSObject()
        answer.put("level", level.toDouble())
        invoke.resolve(answer)
    }

    private fun adjustVolume(change: Float): Float {
        val steps = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
        val now = audio.getStreamVolume(AudioManager.STREAM_MUSIC)
        // The buttons may have moved it since the last swipe.
        if (Math.round(volume * steps) != now) volume = now.toFloat() / steps
        volume = (volume + change).coerceIn(0f, 1f)
        val next = Math.round(volume * steps)
        if (next != now) audio.setStreamVolume(AudioManager.STREAM_MUSIC, next, 0)
        return volume
    }

    private fun adjustBrightness(change: Float): Float {
        val params = activity.window.attributes
        val now = if (params.screenBrightness >= 0) {
            params.screenBrightness
        } else {
            Settings.System.getInt(activity.contentResolver, Settings.System.SCREEN_BRIGHTNESS, 128) / 255f
        }
        params.screenBrightness = (now + change).coerceIn(0.01f, 1f)
        activity.window.attributes = params
        return params.screenBrightness
    }

    @Command
    fun sessionStart(invoke: Invoke) {
        val args = invoke.parseArgs(NowPlayingArgs::class.java)
        playback.start(args.title, args.subtitle, args.coverUrl, (args.duration * 1000).toLong())
        invoke.resolve()
    }

    @Command
    fun sessionState(invoke: Invoke) {
        val args = invoke.parseArgs(StateArgs::class.java)
        playback.state(args.playing, (args.position * 1000).toLong())
        invoke.resolve()
    }

    @Command
    fun sessionStop(invoke: Invoke) {
        playback.stop()
        // The swipe set the brightness for the film only.
        val params = activity.window.attributes
        params.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
        activity.window.attributes = params
        invoke.resolve()
    }

    @Command
    fun mini(invoke: Invoke) {
        val args = invoke.parseArgs(MiniArgs::class.java)
        if (args.on && activity.packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) {
            // Android refuses shapes outside this range.
            val shape = (args.width.toFloat() / args.height).coerceIn(0.42f, 2.39f)
            val params = PictureInPictureParams.Builder().setAspectRatio(Rational((shape * 1000).toInt(), 1000))
            activity.enterPictureInPictureMode(params.build())
        }
        invoke.resolve()
    }

    override fun onStop(activity: AppCompatActivity) = playback.hidden()

    @Command
    fun display(invoke: Invoke) {
        val display = activity.window.decorView.display
        val answer = JSObject()
        answer.put("refreshRate", (display?.refreshRate ?: 60f).toDouble())
        answer.put("hdrTypes", JSArray(hdrTypes(display).toTypedArray()))
        invoke.resolve(answer)
    }

    private companion object {
        const val NOTIFY_REQUEST = 71
    }

    private fun hdrTypes(display: Display?): List<Int> {
        if (display == null) return emptyList()
        val types = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            display.mode.supportedHdrTypes
        } else {
            @Suppress("DEPRECATION")
            display.hdrCapabilities?.supportedHdrTypes
        }
        return types?.toList() ?: emptyList()
    }
}
