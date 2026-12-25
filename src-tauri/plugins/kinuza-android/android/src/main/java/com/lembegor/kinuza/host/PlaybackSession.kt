package com.lembegor.kinuza.host

import android.app.Activity
import android.app.PictureInPictureParams
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.BitmapFactory
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.util.Rational
import java.net.URL
import java.util.concurrent.Executors

/**
 * Kinuza as Android's current player: headset and picture-in-picture buttons, the audio focus other apps share with it,
 * and a pause when headphones come out. Every request goes to the interface, which owns the playback.
 */
class PlaybackSession(private val activity: Activity) {
    private val audio = activity.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val covers = Executors.newSingleThreadExecutor()
    private var session: MediaSession? = null
    private var coverUrl: String? = null
    private var playing = false
    private var resumeOnFocus = false
    private var shape = Rational(16, 9)

    /** Android refuses shapes outside this range. */
    fun miniWindow(width: Int, height: Int): PictureInPictureParams {
        shape = Rational(((width.toFloat() / height).coerceIn(0.42f, 2.39f) * 1000).toInt(), 1000)
        return miniWindow()
    }

    /** Leaving Kinuza with a film on turns it into the small window by itself, from Android 12 on. */
    private fun miniWindow(): PictureInPictureParams = PictureInPictureParams.Builder()
        .setAspectRatio(shape)
        .apply { if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) setAutoEnterEnabled(playing) }
        .build()

    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
        .setAudioAttributes(
            AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build(),
        )
        .setOnAudioFocusChangeListener { change ->
            when (change) {
                AudioManager.AUDIOFOCUS_LOSS -> {
                    resumeOnFocus = false
                    nativeKey("pause", 0.0)
                }
                AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
                    resumeOnFocus = playing
                    nativeKey("pause", 0.0)
                }
                AudioManager.AUDIOFOCUS_GAIN -> {
                    if (resumeOnFocus) nativeKey("play", 0.0)
                    resumeOnFocus = false
                }
            }
        }
        .build()

    private val unplugged = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = nativeKey("pause", 0.0)
    }
    private var listening = false

    fun start(title: String, subtitle: String, cover: String?, duration: Long) {
        val current = session ?: MediaSession(activity, "Kinuza").also {
            it.setCallback(buttons)
            it.isActive = true
            session = it
        }
        val details = MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, subtitle)
            .putLong(MediaMetadata.METADATA_KEY_DURATION, duration)
        current.setMetadata(details.build())
        coverUrl = cover
        if (cover == null || !cover.startsWith("https://")) return
        covers.execute {
            val picture = runCatching { URL(cover).openStream().use(BitmapFactory::decodeStream) }.getOrNull() ?: return@execute
            activity.runOnUiThread {
                if (coverUrl == cover) session?.setMetadata(details.putBitmap(MediaMetadata.METADATA_KEY_ART, picture).build())
            }
        }
    }

    fun state(playing: Boolean, position: Long) {
        this.playing = playing
        activity.setPictureInPictureParams(miniWindow())
        if (playing && !listening) {
            audio.requestAudioFocus(focus)
            activity.registerReceiver(unplugged, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY))
            listening = true
        }
        session?.setPlaybackState(
            PlaybackState.Builder()
                .setActions(
                    PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
                        PlaybackState.ACTION_SEEK_TO or PlaybackState.ACTION_FAST_FORWARD or PlaybackState.ACTION_REWIND or
                        PlaybackState.ACTION_SKIP_TO_NEXT,
                )
                .setState(if (playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED, position, if (playing) 1f else 0f)
                .build(),
        )
    }

    fun stop() {
        playing = false
        activity.setPictureInPictureParams(miniWindow())
        resumeOnFocus = false
        coverUrl = null
        if (listening) {
            activity.unregisterReceiver(unplugged)
            audio.abandonAudioFocusRequest(focus)
            listening = false
        }
        session?.release()
        session = null
    }

    /** The film is out of sight: the screen is locked, or picture-in-picture was closed. */
    fun hidden() {
        if (playing) nativeKey("pause", 0.0)
    }

    private val buttons = object : MediaSession.Callback() {
        override fun onPlay() = nativeKey("play", 0.0)
        override fun onPause() = nativeKey("pause", 0.0)
        override fun onStop() = nativeKey("stop", 0.0)
        override fun onSkipToNext() = nativeKey("next", 0.0)
        override fun onFastForward() = nativeKey("seekBy", STEP_SECONDS)
        override fun onRewind() = nativeKey("seekBy", -STEP_SECONDS)
        override fun onSeekTo(position: Long) = nativeKey("seekTo", position / 1000.0)
    }

    private external fun nativeKey(action: String, seconds: Double)

    private companion object {
        const val STEP_SECONDS = 10.0
    }
}
