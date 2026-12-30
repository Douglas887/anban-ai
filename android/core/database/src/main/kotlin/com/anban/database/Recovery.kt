package com.anban.database

import androidx.room.*

@Entity(primaryKeys = ["owner", "kind", "resource"])
data class Pending(val owner: String, val kind: String, val resource: String, val task: String)

@Dao
interface Tasks {
    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun save(task: Pending)

    @Query("SELECT * FROM Pending WHERE owner=:owner ORDER BY rowid")
    suspend fun find(owner: String): List<Pending>

    @Query("DELETE FROM Pending WHERE owner=:owner AND task=:task")
    suspend fun finish(owner: String, task: String)

    @Query(
        "DELETE FROM Pending WHERE owner=:owner AND resource=:room AND (kind='chat' OR kind LIKE 'chat:%')"
    )
    suspend fun discardRoom(owner: String, room: String)

    @Transaction
    suspend fun register(task: Pending, interrupt: Boolean) {
        if (interrupt) discardRoom(task.owner, task.resource)
        save(task)
    }

    @Query("DELETE FROM Pending") suspend fun clear()
}

@Database(entities = [Pending::class], version = 1)
abstract class Recovery : RoomDatabase() {
    abstract fun tasks(): Tasks
}
