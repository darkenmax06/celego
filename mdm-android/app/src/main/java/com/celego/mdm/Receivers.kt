package com.celego.mdm

import android.app.admin.DeviceAdminReceiver
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import java.util.Date
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

class AdminReceiver : DeviceAdminReceiver()

/** Runs commands sent with adb; the answer is returned as result data. */
class CommandReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val done = CountDownLatch(1)
        var answer = "running: check with cmd status"
        thread {
            val text = runCatching { run(context.applicationContext, intent) }
                .getOrElse { "error: ${it.message}" }
            synchronized(done) { answer = text }
            done.countDown()
        }
        // Android kills an app whose broadcast runs past 10 seconds. A slow
        // network call keeps going alone: the device owner process stays alive.
        val result = goAsync()
        thread {
            done.await(ANSWER_WAIT_MS, TimeUnit.MILLISECONDS)
            result.resultData = synchronized(done) { answer }
            result.finish()
        }
    }

    private fun run(context: Context, intent: Intent): String {
        val celego = CelegoSync(context)
        when (intent.getStringExtra("cmd")) {
            "status" -> return (PolicyController(context).status() +
                mapOf("enrolled" to celego.isEnrolled.toString(), "last_sync" to Date(celego.lastSync).toString()))
                .entries.joinToString("\n") { "${it.key}=${it.value}" }
            "enroll" -> {
                celego.enroll(
                    intent.getStringExtra("url") ?: return "error: missing url",
                    intent.getStringExtra("code") ?: return "error: missing code",
                )
                // USB debugging may be off by now: the screen confirms it to whoever holds the phone.
                context.startActivity(Intent(context, StatusActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            "server" -> celego.setServer(intent.getStringExtra("url") ?: return "error: missing url")
            "sync" -> if (celego.isEnrolled) celego.sync() else return "error: not enrolled"
            else -> return "error: unknown cmd"
        }
        return "ok"
    }

    private companion object {
        const val ANSWER_WAIT_MS = 8_000L
    }
}
