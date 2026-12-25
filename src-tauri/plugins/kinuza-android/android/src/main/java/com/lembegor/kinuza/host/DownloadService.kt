package com.lembegor.kinuza.host

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

/** Keeps the process and Wi-Fi running while films download with the screen off. It lives only as long as a download does. */
class DownloadService : Service() {
    private var power: PowerManager.WakeLock? = null
    private var wifi: WifiManager.WifiLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_PAUSE) {
            nativePause()
            return START_NOT_STICKY
        }
        val note = note(this, intent?.getStringExtra(TITLE).orEmpty(), intent?.getStringExtra(TEXT).orEmpty(), intent?.getIntExtra(PROGRESS, 0) ?: 0)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTE_ID, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTE_ID, note)
        }
        if (power == null) {
            power = (getSystemService(Context.POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "kinuza:downloads")
                .apply { acquire() }
            @Suppress("DEPRECATION")
            wifi = (applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager)
                .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "kinuza:downloads").apply { acquire() }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        power?.release()
        wifi?.release()
        super.onDestroy()
    }

    private external fun nativePause()

    companion object {
        private const val CHANNEL = "downloads"
        private const val NOTE_ID = 1
        private const val ACTION_PAUSE = "pause"
        private const val TITLE = "title"
        private const val TEXT = "text"
        private const val PROGRESS = "progress"
        private var running = false

        fun show(context: Context, title: String, text: String, progress: Int) {
            if (running) {
                manager(context).notify(NOTE_ID, note(context, title, text, progress))
                return
            }
            manager(context).createNotificationChannel(
                NotificationChannel(CHANNEL, context.getString(R.string.kinuza_downloads), NotificationManager.IMPORTANCE_LOW),
            )
            val start = Intent(context, DownloadService::class.java).putExtra(TITLE, title).putExtra(TEXT, text).putExtra(PROGRESS, progress)
            // Android refuses this to an app in the background; the next call after the user comes back succeeds.
            running = runCatching { context.startForegroundService(start) }.isSuccess
        }

        fun hide(context: Context) {
            if (!running) return
            running = false
            context.stopService(Intent(context, DownloadService::class.java))
        }

        private fun manager(context: Context) = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        private fun note(context: Context, title: String, text: String, progress: Int): Notification {
            val open = context.packageManager.getLaunchIntentForPackage(context.packageName)
            val pause = Intent(context, DownloadService::class.java).setAction(ACTION_PAUSE)
            return Notification.Builder(context, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_sys_download)
                .setContentTitle(title)
                .setContentText(text)
                .setProgress(100, progress, false)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE))
                .addAction(
                    Notification.Action.Builder(
                        null,
                        context.getString(R.string.kinuza_pause),
                        PendingIntent.getService(context, 0, pause, PendingIntent.FLAG_IMMUTABLE),
                    ).build(),
                )
                .build()
        }
    }
}
