package com.lembegor.kinuza

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Process

/** Opens Kinuza again in a new process. It lives in a process of its own, so it outlasts the one that asked for it. */
class RestartActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    Handler(Looper.getMainLooper()).postDelayed({
      startActivity(Intent(intent).setClass(this, MainActivity::class.java).putExtra(AGAIN, true).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      finish()
    }, OLD_PROCESS_GONE_MS)
  }

  override fun onDestroy() {
    super.onDestroy()
    Process.killProcess(Process.myPid())
  }

  companion object {
    /** Marks a window that was already opened anew, so two of them can never restart each other forever. */
    const val AGAIN = "again"
    private const val OLD_PROCESS_GONE_MS = 350L
  }
}
