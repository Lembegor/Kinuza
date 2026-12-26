package com.lembegor.kinuza.host

import android.app.Activity
import android.content.pm.ApplicationInfo
import android.graphics.Bitmap
import android.graphics.Color
import android.media.MediaCodecInfo.CodecProfileLevel
import android.media.MediaCodecList
import android.media.MediaFormat
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import android.view.Display
import android.view.PixelCopy
import android.view.Surface
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.MediaClock
import androidx.media3.exoplayer.NoSampleRenderer
import androidx.media3.exoplayer.Renderer
import androidx.media3.exoplayer.RenderersFactory
import androidx.media3.exoplayer.SeekParameters
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.exoplayer.video.MediaCodecVideoRenderer
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream

/**
 * The picture of films mpv cannot show well here: HDR on an HDR screen and video above its limit. Android's own decoder
 * draws it straight into a surface below mpv's. Everything else stays with mpv: it plays the sound, draws the subtitles
 * over this picture and sets the time, which [MpvClock] follows. `mpv/media3.rs` decides and keeps the two in step.
 */
@OptIn(UnstableApi::class)
class SystemPicture(
    private val activity: Activity,
    private val parent: ViewGroup,
    private val tell: (String, String) -> Unit,
    private val moved: () -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private var player: ExoPlayer? = null
    private var clock: MpvClock? = null
    private var view: SurfaceView? = null
    private var seek = 0
    private var decoder = ""
    private var area = intArrayOf(0, 0, 0, 0)
    private var zoom = 1f
    private var aspect = 0f
    private var fps = 0f
    private var rendered = 0
    private var renderedAt = 0L

    fun open(address: String) {
        close()
        val surface = SurfaceView(activity).apply {
            isClickable = false
            isFocusable = false
        }
        // Under mpv's surface, which is above it by its own order (VideoSurface).
        parent.addView(surface, 0, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        view = surface
        // Around the film: the surfaces leave the edges to the window, which has the color of the page.
        parent.setBackgroundColor(Color.BLACK)
        val time = MpvClock()
        clock = time
        val renderers = RenderersFactory { handler, videoListener, _, _, _ ->
            arrayOf<Renderer>(
                MediaCodecVideoRenderer.Builder(activity)
                    .setEnableDecoderFallback(true)
                    .setEventHandler(handler)
                    .setEventListener(videoListener)
                    .setMaxDroppedFramesToNotify(DROPPED_TO_NOTIFY)
                    .build(),
                time,
            )
        }
        val load = DefaultLoadControl.Builder()
            .setBufferDurationsMs(BUFFER_MS, BUFFER_MS, START_MS, START_MS)
            .setTargetBufferBytes(BUFFER_BYTES)
            .setPrioritizeTimeOverSizeThresholds(false)
            .build()
        val next = ExoPlayer.Builder(activity, renderers).setLoadControl(load).build()
        // The torrent engine answers when the pieces are here, which can take minutes.
        val source = DefaultHttpDataSource.Factory().setConnectTimeoutMs(READ_TIMEOUT_MS).setReadTimeoutMs(READ_TIMEOUT_MS)
        next.setVideoSurfaceView(surface)
        next.setSeekParameters(SeekParameters.EXACT)
        next.videoChangeFrameRateStrategy = C.VIDEO_CHANGE_FRAME_RATE_STRATEGY_OFF
        next.trackSelectionParameters = next.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, true)
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
            .build()
        next.addListener(object : Player.Listener {
            // Dolby Vision without a plain layer, for one: the file opens, but nothing here can show it.
            override fun onTracksChanged(tracks: Tracks) {
                if (player === next && !tracks.isEmpty && !tracks.isTypeSelected(C.TRACK_TYPE_VIDEO)) tell("failed", "no decoder takes this video")
            }

            override fun onVideoSizeChanged(size: VideoSize) = fit()

            override fun onPlaybackStateChanged(state: Int) {
                if (player !== next) return
                // The film is ready once its frame is on the screen, so mpv does not start the sound over a still.
                if (state == Player.STATE_READY) tell("ready", seek.toString())
                if (state == Player.STATE_BUFFERING) tell("waiting", seek.toString())
            }

            override fun onPlayerError(error: PlaybackException) {
                if (player === next) tell("failed", error.errorCodeName + ": " + (error.cause?.message ?: error.message))
            }
        })
        next.addAnalyticsListener(object : AnalyticsListener {
            override fun onVideoDecoderInitialized(time: AnalyticsListener.EventTime, name: String, at: Long, took: Long) {
                decoder = name
            }
        })
        next.setMediaSource(ProgressiveMediaSource.Factory(source).createMediaSource(MediaItem.fromUri(Uri.parse(address))))
        player = next
        parent.addOnLayoutChangeListener(relaid)
        fit()
    }

    /** Shows the frame at [seconds] and says `ready` with [number] when it is there. */
    fun seek(seconds: Double, number: Int) {
        val current = player ?: return
        seek = number
        current.playWhenReady = false
        clock?.hold(seconds)
        current.seekTo((seconds * 1000).toLong())
        if (current.playbackState == Player.STATE_IDLE) current.prepare()
    }

    fun run(on: Boolean) {
        clock?.run(on)
        player?.playWhenReady = on
        main.removeCallbacks(report)
        if (on) main.post(report)
    }

    fun speed(value: Float) {
        clock?.speed = value
    }

    fun close() {
        parent.removeOnLayoutChangeListener(relaid)
        main.removeCallbacks(report)
        clock?.run(false)
        clock = null
        player?.release()
        player = null
        view?.let(parent::removeView)
        parent.background = null
        view = null
        decoder = ""
        rendered = 0
    }

    fun setFrameRate(value: Float) {
        fps = value
        view?.let { applyFrameRate(it.holder.surface, value, it.display) }
    }

    fun place(x: Int, y: Int, width: Int, height: Int) {
        area = intArrayOf(x, y, width, height)
        fit()
    }

    /** [zoom] is a factor and [aspect] width by height, 0 for the film's own. */
    fun shape(zoom: Float, aspect: Float) {
        this.zoom = zoom
        this.aspect = aspect
        fit()
    }

    /** Where the film lies inside the area it was given. */
    fun fitted(): IntArray? {
        val video = player?.videoFormat ?: return null
        if (video.width <= 0 || video.height <= 0) return null
        val whole = if (area[2] > 0 && area[3] > 0) area else intArrayOf(0, 0, parent.width, parent.height)
        val turned = video.rotationDegrees % 180 != 0
        val own = video.width * video.pixelWidthHeightRatio / video.height
        val shape = if (aspect > 0) aspect else if (turned) 1 / own else own
        var width = whole[2] * zoom
        var height = width / shape
        if (height > whole[3] * zoom) {
            height = whole[3] * zoom
            width = height * shape
        }
        return intArrayOf(
            whole[0] + Math.round((whole[2] - width) / 2),
            whole[1] + Math.round((whole[3] - height) / 2),
            Math.round(width),
            Math.round(height),
        )
    }

    /** The picture-in-picture window is all film, and the page hears of its size too late to place it. */
    private val relaid = View.OnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
        if (activity.isInPictureInPictureMode) {
            area = intArrayOf(0, 0, 0, 0)
            parent.post { fit() }
        }
    }

    private fun fit() {
        val surface = view ?: return
        val (x, y, width, height) = fitted() ?: return
        val params = surface.layoutParams as FrameLayout.LayoutParams
        if (params.leftMargin == x && params.topMargin == y && params.width == width && params.height == height) return
        params.leftMargin = x
        params.topMargin = y
        params.width = width
        params.height = height
        surface.layoutParams = params
        moved()
    }

    /** What mpv's statistics would say of its own picture, in mpv's words. */
    fun stats(): JSONObject {
        val format = player?.videoFormat
        val counters = player?.videoDecoderCounters?.apply { ensureUpdated() }
        val now = SystemClock.elapsedRealtime()
        val frames = counters?.renderedOutputBufferCount ?: 0
        val seconds = (now - renderedAt) / 1000.0
        val rate = if (renderedAt > 0 && seconds > 0 && frames >= rendered) (frames - rendered) / seconds else 0.0
        rendered = frames
        renderedAt = now
        return JSONObject().apply {
            put("current-vo", "media3")
            put("hwdec-current", decoder)
            put("width", format?.width ?: 0)
            put("height", format?.height ?: 0)
            put("video-codec", listOfNotNull(format?.sampleMimeType?.removePrefix("video/"), format?.codecs).joinToString(" "))
            put("video-format", format?.sampleMimeType?.removePrefix("video/") ?: "")
            put("estimated-vf-fps", rate)
            put("frame-drop-count", counters?.droppedBufferCount ?: 0)
            put("decoder-frame-drop-count", counters?.droppedInputBufferCount ?: 0)
            put("video-params/gamma", transferName(format?.colorInfo?.colorTransfer))
            put("video-params/primaries", if (format?.colorInfo?.colorSpace == C.COLOR_SPACE_BT2020) "bt.2020" else "bt.709")
            format?.colorInfo?.lumaBitdepth?.takeIf { it > 0 }?.let { put("video-params/pixelformat", "$it bit") }
        }
    }

    private fun transferName(transfer: Int?) = when (transfer) {
        C.COLOR_TRANSFER_ST2084 -> "pq"
        C.COLOR_TRANSFER_HLG -> "hlg"
        else -> "bt.1886"
    }

    private val report = object : Runnable {
        override fun run() {
            fit()
            tell("stats", stats().toString())
            main.postDelayed(this, REPORT_MS)
        }
    }

    /** Saves the frame on the screen, without subtitles, as mpv does. */
    fun saveFrame(path: String, done: (Result<Unit>) -> Unit) {
        val surface = view
        val video = player?.videoFormat
        if (surface == null || video == null || !surface.holder.surface.isValid) return done(Result.failure(IllegalStateException("no picture")))
        val picture = Bitmap.createBitmap(video.width, video.height, Bitmap.Config.ARGB_8888)
        PixelCopy.request(surface, picture, { code ->
            Thread {
                done(runCatching {
                    check(code == PixelCopy.SUCCESS) { "the frame could not be read ($code)" }
                    FileOutputStream(File(path)).use { picture.compress(Bitmap.CompressFormat.PNG, 100, it) }
                    Unit
                })
            }.start()
        }, main)
    }

    companion object {
        private const val BUFFER_MS = 20_000
        private const val START_MS = 500
        // The film is on disk already; a large buffer would only take memory from the rest.
        private const val BUFFER_BYTES = 48 * 1024 * 1024
        private const val READ_TIMEOUT_MS = 600_000
        private const val REPORT_MS = 1000L
        private const val DROPPED_TO_NOTIFY = 50
        private const val FORCE_PROPERTY = "debug.kinuza.media3"

        private val MIMES = mapOf(
            "h264" to MimeTypes.VIDEO_H264,
            "hevc" to MimeTypes.VIDEO_H265,
            "vp9" to MimeTypes.VIDEO_VP9,
            "av1" to MimeTypes.VIDEO_AV1,
        )

        /**
         * On a display with a single refresh rate there is nothing to ask for, and Android would still slow the whole app
         * down to the film's rate: every gesture and animation over the film at 24 or 30 frames a second.
         */
        fun applyFrameRate(surface: Surface, fps: Float, display: Display?) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R || !surface.isValid) return
            if (display != null && display.supportedModes.distinctBy { Math.round(it.refreshRate) }.size < 2) return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                surface.setFrameRate(fps, Surface.FRAME_RATE_COMPATIBILITY_FIXED_SOURCE, Surface.CHANGE_FRAME_RATE_ALWAYS)
            } else {
                surface.setFrameRate(fps, Surface.FRAME_RATE_COMPATIBILITY_FIXED_SOURCE)
            }
        }

        /** Whether a hardware decoder promises this video at its full rate, or any one with [anyDecoder]. [codec] is mpv's name for it. */
        fun decodes(codec: String, tenBit: Boolean, dolbyVision: Int, width: Int, height: Int, fps: Double, anyDecoder: Boolean): Boolean {
            // Profile 5 has no layer a plain decoder understands.
            val mime = if (dolbyVision == 5) MimeTypes.VIDEO_DOLBY_VISION else MIMES[codec] ?: return false
            val format = MediaFormat.createVideoFormat(mime, width, height)
            if (fps > 0) format.setFloat(MediaFormat.KEY_FRAME_RATE, fps.toFloat())
            if (tenBit && dolbyVision != 5) {
                when (codec) {
                    "hevc" -> format.setInteger(MediaFormat.KEY_PROFILE, CodecProfileLevel.HEVCProfileMain10)
                    "vp9" -> format.setInteger(MediaFormat.KEY_PROFILE, CodecProfileLevel.VP9Profile2)
                    "av1" -> format.setInteger(MediaFormat.KEY_PROFILE, CodecProfileLevel.AV1ProfileMain10)
                    else -> return false
                }
            }
            return MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.any { info ->
                !info.isEncoder && (info.isHardwareAccelerated || anyDecoder) && info.supportedTypes.any { it.equals(mime, true) } &&
                    runCatching { info.getCapabilitiesForType(mime).isFormatSupported(format) }.getOrDefault(false)
            }
        }

        /** Lets a debug build use this path for any film and with any decoder: `adb shell setprop debug.kinuza.media3 1`. */
        fun forced(activity: Activity): Boolean {
            if (activity.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE == 0) return false
            return runCatching {
                Runtime.getRuntime().exec(arrayOf("getprop", FORCE_PROPERTY)).inputStream.bufferedReader().readText().trim() == "1"
            }.getOrDefault(false)
        }
    }
}

/**
 * The time of the sound mpv plays, for ExoPlayer to show frames by. mpv is asked a few times a second on a thread of its
 * own, because it answers between two steps of its work; in between the clock runs by itself.
 */
@OptIn(UnstableApi::class)
class MpvClock : NoSampleRenderer(), MediaClock {
    private val thread = HandlerThread("mpv-clock").apply { start() }
    private val asker = Handler(thread.looper)
    private var offsetUs = 0L

    @Volatile private var running = false
    @Volatile var speed = 1f
        set(value) = synchronized(this) {
            position = now()
            at = System.nanoTime()
            field = value
        }

    /** Film time in microseconds at the moment [at]. */
    private var position = 0.0
    private var at = System.nanoTime()

    private var doubted = 0.0

    private fun now(): Double = if (running) position + (System.nanoTime() - at) / 1000.0 * speed else position

    fun hold(seconds: Double) = synchronized(this) {
        running = false
        position = seconds * 1e6
    }

    fun run(on: Boolean) {
        synchronized(this) {
            position = now()
            at = System.nanoTime()
            running = on
        }
        asker.removeCallbacksAndMessages(null)
        if (on) asker.post(ask)
    }

    private val ask = object : Runnable {
        override fun run() {
            val before = System.nanoTime()
            val seconds = nativeTime()
            val after = System.nanoTime()
            // An answer that took long is about an unknown moment in between.
            if (!seconds.isNaN() && after - before < SLOW_ANSWER_NS) follow(seconds * 1e6, (before + after) / 2)
            if (running) asker.postDelayed(this, ASK_EVERY_MS)
        }
    }

    private fun follow(told: Double, moment: Long) = synchronized(this) {
        if (!running) return@synchronized
        val current = now()
        val expected = current - (System.nanoTime() - moment) / 1000.0 * speed
        val error = told - expected
        // Right after a start the sound card has nothing to count from yet and mpv's answer is off for a moment, so a large
        // error has to be told twice before the picture jumps.
        val large = Math.abs(error) > JUMP_US
        if (large && Math.abs(error - doubted) > SAME_ERROR_US) {
            doubted = error
            return@synchronized
        }
        doubted = 0.0
        position = current + if (large) error else error * CORRECTION
        at = System.nanoTime()
    }

    /** ExoPlayer releases its renderers with itself. */
    override fun release() {
        running = false
        thread.quitSafely()
    }

    override fun getMediaClock(): MediaClock = this
    override fun getPositionUs(): Long = synchronized(this) { now().toLong() } + offsetUs
    override fun setPlaybackParameters(parameters: PlaybackParameters) = Unit
    override fun getPlaybackParameters() = PlaybackParameters(speed)
    override fun onRendererOffsetChanged(offsetUs: Long) {
        this.offsetUs = offsetUs
    }

    // mpv says when the film is over.
    override fun isEnded() = false
    override fun isReady() = true
    override fun render(positionUs: Long, elapsedRealtimeUs: Long) = Unit
    override fun getName() = "MpvClock"

    private external fun nativeTime(): Double

    private companion object {
        const val ASK_EVERY_MS = 200L
        const val SLOW_ANSWER_NS = 20_000_000L
        const val JUMP_US = 120_000.0
        const val SAME_ERROR_US = 80_000.0
        const val CORRECTION = 0.2
    }
}
