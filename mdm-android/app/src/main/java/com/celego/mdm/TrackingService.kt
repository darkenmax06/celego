package com.celego.mdm

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.location.LocationRequest
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Records the location during work hours and contacts Celego every interval, which
 * is also how a change in the panel reaches the phone in about a minute. The
 * permanent notification tells whoever holds the phone when it is being tracked.
 */
class TrackingService : Service() {

    private val handler = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val syncing = AtomicBoolean(false)
    private lateinit var manager: LocationManager
    private var intervalMs = 0L
    private var lastPoint = 0L
    @Volatile private var lastSync = 0L

    private val listener = object : LocationListener {
        override fun onLocationChanged(location: Location) = record(location)
        override fun onProviderEnabled(provider: String) = Unit
        override fun onProviderDisabled(provider: String) = Unit

        @Deprecated("Required before Android 11")
        override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
    }

    private val tick = object : Runnable {
        override fun run() {
            val policy = Policy.load(this@TrackingService)
            val tracking = policy?.isTrackingTime() == true
            setTracking(if (tracking) policy!!.intervalMs else 0)
            // Outside work hours SyncJob keeps contact every 15 minutes. A recorded
            // position is sent at once; this covers a phone that gets no location.
            if (tracking && SystemClock.elapsedRealtime() - lastSync > policy!!.intervalMs * 3 / 4) sync()
            handler.postDelayed(this, policy?.intervalMs ?: IDLE_MS)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        manager = getSystemService(LocationManager::class.java)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.channel), NotificationManager.IMPORTANCE_LOW)
        )
        startForeground(NOTIFICATION, notification())
        if (!CelegoSync(this).isEnrolled) {
            stopSelf()
            return START_NOT_STICKY
        }
        handler.removeCallbacks(tick)
        tick.run()
        return START_STICKY
    }

    override fun onDestroy() {
        handler.removeCallbacks(tick)
        setTracking(0)
        worker.shutdown()
        super.onDestroy()
    }

    @SuppressLint("MissingPermission") // The device owner grants them to itself.
    private fun setTracking(interval: Long) {
        if (interval == intervalMs) return
        manager.removeUpdates(listener)
        intervalMs = interval
        if (interval > 0) {
            val providers =
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && manager.hasProvider(LocationManager.FUSED_PROVIDER)) {
                    listOf(LocationManager.FUSED_PROVIDER, LocationManager.GPS_PROVIDER)
                } else {
                    listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)
                }
            providers.filter { it in manager.allProviders }.forEach { provider ->
                runCatching { request(provider, interval / 2) }
                    .onFailure { Log.w(PolicyController.TAG, "no location from $provider", it) }
            }
        }
        getSystemService(NotificationManager::class.java).notify(NOTIFICATION, notification())
    }

    @SuppressLint("MissingPermission")
    private fun request(provider: String, interval: Long) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            // Without a quality the fused provider saves power and is off by hundreds of meters.
            val request = LocationRequest.Builder(interval).setQuality(LocationRequest.QUALITY_HIGH_ACCURACY).build()
            manager.requestLocationUpdates(provider, request, mainExecutor, listener)
        } else {
            manager.requestLocationUpdates(provider, interval, 0f, listener, Looper.getMainLooper())
        }
    }

    /** Two providers report the same place: keep about one point per interval. */
    private fun record(location: Location) {
        if (location.time - lastPoint < intervalMs * 3 / 4) return
        lastPoint = location.time
        val point = JSONObject()
            .put("latitude", location.latitude)
            .put("longitude", location.longitude)
            .put("battery", PolicyController(this).battery())
            .put("capturedAt", location.time)
        if (location.hasAccuracy()) point.put("accuracy", location.accuracy.toDouble())
        if (location.hasSpeed()) point.put("speed", location.speed.toDouble())
        if (location.hasBearing()) point.put("heading", location.bearing.toDouble())
        worker.execute {
            PositionStore.get(this).add(point)
            sync()
        }
    }

    private fun sync() {
        if (!syncing.compareAndSet(false, true)) return
        lastSync = SystemClock.elapsedRealtime()
        // Not on the worker: a slow network must not delay saving positions.
        Thread {
            runCatching { CelegoSync(applicationContext).sync() }
                .onFailure { Log.w(PolicyController.TAG, "sync failed", it) }
            syncing.set(false)
        }.start()
    }

    private fun notification(): Notification = Notification.Builder(this, CHANNEL)
        .setSmallIcon(android.R.drawable.ic_menu_mylocation)
        .setContentTitle(getString(R.string.app_name))
        .setContentText(getString(if (intervalMs > 0) R.string.tracking_on else R.string.tracking_off))
        .setOngoing(true)
        .setContentIntent(
            PendingIntent.getActivity(this, 0, Intent(this, StatusActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        )
        .build()

    companion object {
        private const val CHANNEL = "tracking"
        private const val NOTIFICATION = 1
        private const val IDLE_MS = 60_000L

        fun start(context: Context) {
            runCatching { context.startForegroundService(Intent(context, TrackingService::class.java)) }
                .onFailure { Log.w(PolicyController.TAG, "tracking not started", it) }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, TrackingService::class.java))
        }
    }
}
