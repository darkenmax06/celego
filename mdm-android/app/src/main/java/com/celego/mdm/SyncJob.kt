package com.celego.mdm

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.util.Log
import kotlin.concurrent.thread

/** Every 15 minutes, the shortest period Android allows: contact outside work hours, and a safety net. */
class SyncJob : JobService() {

    override fun onStartJob(params: JobParameters): Boolean {
        thread {
            PolicyController(this).refresh()
            val celego = CelegoSync(this)
            runCatching { celego.sync() }.onFailure { Log.w(PolicyController.TAG, "sync failed", it) }
            // Brings tracking back if the phone killed it.
            if (celego.isEnrolled) TrackingService.start(this)
            jobFinished(params, false)
        }
        return true
    }

    override fun onStopJob(params: JobParameters) = false

    companion object {
        private const val JOB_ID = 1
        private const val PERIOD_MS = 15 * 60_000L

        fun schedule(context: Context) {
            val scheduler = context.getSystemService(JobScheduler::class.java)
            if (scheduler.getPendingJob(JOB_ID) != null) return
            scheduler.schedule(
                JobInfo.Builder(JOB_ID, ComponentName(context, SyncJob::class.java)).setPeriodic(PERIOD_MS).build()
            )
        }
    }
}
