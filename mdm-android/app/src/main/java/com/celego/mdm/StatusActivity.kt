package com.celego.mdm

import android.app.Activity
import android.app.admin.DevicePolicyManager
import android.content.Intent
import android.os.Bundle
import android.text.InputType
import android.text.format.DateUtils
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import kotlin.concurrent.thread

/** Enrolls the phone, then shows its state to whoever holds it, who cannot change it here. */
class StatusActivity : Activity() {

    private lateinit var message: TextView
    private lateinit var details: TextView
    private lateinit var enrollForm: LinearLayout
    private lateinit var sync: Button
    private lateinit var screenLock: Button

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val padding = (16 * resources.displayMetrics.density).toInt()
        message = TextView(this).apply { textSize = 18f }
        details = TextView(this).apply { textSize = 16f }
        val url = EditText(this).apply {
            id = View.generateViewId()
            setText(R.string.default_url)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
        }
        val code = EditText(this).apply {
            id = View.generateViewId()
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        }
        enrollForm = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(TextView(context).apply { setText(R.string.server_url); labelFor = url.id })
            addView(url)
            addView(TextView(context).apply { setText(R.string.enroll_code); labelFor = code.id })
            addView(code)
            addView(Button(context).apply {
                setText(R.string.enroll)
                setOnClickListener {
                    work {
                        CelegoSync(applicationContext).enroll(url.text.toString(), code.text.toString())
                        getString(R.string.enrolled)
                    }
                }
            })
        }
        sync = Button(this).apply {
            setText(R.string.sync_now)
            setOnClickListener { work { CelegoSync(applicationContext).sync(); getString(R.string.synced) } }
        }
        screenLock = Button(this).apply {
            setText(R.string.set_screen_lock)
            setOnClickListener { startActivity(Intent(DevicePolicyManager.ACTION_SET_NEW_PASSWORD)) }
        }
        setContentView(
            ScrollView(this).apply {
                addView(LinearLayout(context).apply {
                    orientation = LinearLayout.VERTICAL
                    setPadding(padding, padding, padding, padding)
                    listOf(message, enrollForm, screenLock, sync, details).forEach(::addView)
                })
            }
        )
    }

    override fun onResume() {
        super.onResume()
        showDetails()
    }

    private fun work(action: () -> String) {
        message.setText(R.string.working)
        thread {
            val result = runCatching(action).getOrElse {
                getString(if (it is HttpError && it.code == 403) R.string.bad_code else R.string.no_connection)
            }
            runOnUiThread {
                message.text = result
                showDetails()
            }
        }
    }

    private fun showDetails() {
        val policy = PolicyController(this)
        val celego = CelegoSync(this)
        fun View.showIf(on: Boolean) { visibility = if (on) View.VISIBLE else View.GONE }
        enrollForm.showIf(policy.isOwner && !celego.isEnrolled)
        sync.showIf(celego.isEnrolled)
        screenLock.showIf(celego.isEnrolled && !policy.isScreenLockOn())
        details.text = buildString {
            append(
                getString(
                    when {
                        !policy.isOwner -> R.string.not_owner
                        !celego.isEnrolled -> R.string.enroll_intro
                        else -> R.string.managed
                    }
                )
            )
            if (celego.lastSync > 0) {
                val time = DateUtils.formatDateTime(
                    this@StatusActivity, celego.lastSync, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_TIME,
                )
                append("\n\n").append(getString(R.string.last_sync, time))
            }
        }
    }
}
