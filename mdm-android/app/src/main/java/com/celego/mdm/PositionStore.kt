package com.celego.mdm

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject

/** Positions waiting to be sent. They survive a restart and hours without network. */
class PositionStore private constructor(context: Context) : SQLiteOpenHelper(context, "positions.db", null, 1) {

    class Batch(val lastId: Long, val points: JSONArray)

    override fun onCreate(db: SQLiteDatabase) =
        db.execSQL("CREATE TABLE positions (id INTEGER PRIMARY KEY AUTOINCREMENT, point TEXT NOT NULL)")

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit

    fun add(point: JSONObject) {
        val id = writableDatabase.insert("positions", null, ContentValues().apply { put("point", point.toString()) })
        // About a month offline; the oldest go first.
        writableDatabase.delete("positions", "id <= ?", arrayOf((id - MAX_WAITING).toString()))
    }

    fun next(): Batch {
        val points = JSONArray()
        var lastId = 0L
        readableDatabase.rawQuery("SELECT id, point FROM positions ORDER BY id LIMIT $BATCH", null).use {
            while (it.moveToNext()) {
                lastId = it.getLong(0)
                points.put(JSONObject(it.getString(1)))
            }
        }
        return Batch(lastId, points)
    }

    fun remove(batch: Batch) {
        writableDatabase.delete("positions", "id <= ?", arrayOf(batch.lastId.toString()))
    }

    companion object {
        /** The server refuses bigger batches. */
        const val BATCH = 500
        private const val MAX_WAITING = 20_000L

        @Volatile private var instance: PositionStore? = null

        fun get(context: Context): PositionStore = instance ?: synchronized(this) {
            instance ?: PositionStore(context.applicationContext).also { instance = it }
        }
    }
}
