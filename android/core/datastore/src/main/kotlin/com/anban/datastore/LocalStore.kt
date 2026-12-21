package com.anban.datastore

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.datastore.preferences.core.*
import androidx.datastore.preferences.preferencesDataStore
import java.security.KeyStore
import java.util.UUID
import javax.crypto.*
import javax.crypto.spec.GCMParameterSpec

private val Context.settings by preferencesDataStore("settings")

interface Credentials {
    fun read(): String?

    fun write(value: String?)
}

class LocalStore(private val context: Context) : Credentials {
    suspend fun device(): String {
        val key = stringPreferencesKey("installation")
        return context.settings
            .edit { if (it[key] == null) it[key] = UUID.randomUUID().toString() }[key]!!
    }

    private val vault = context.getSharedPreferences("session", Context.MODE_PRIVATE)

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val alias = "anban-session-v1"
        return ks.getKey(alias, null) as? SecretKey
            ?: KeyGenerator.getInstance("AES", "AndroidKeyStore").run {
                init(
                    KeyGenParameterSpec.Builder(
                            alias,
                            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                        )
                        .setBlockModes("GCM")
                        .setEncryptionPaddings("NoPadding")
                        .build()
                )
                generateKey()
            }
    }

    override fun read(): String? {
        val saved = vault.getString("tokens", null) ?: return null
        return runCatching {
                val bytes = android.util.Base64.decode(saved, 2)
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes.copyOf(12)))
                cipher.doFinal(bytes, 12, bytes.size - 12).decodeToString()
            }
            .getOrNull()
    }

    override fun write(value: String?) {
        val encoded =
            value?.let {
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.ENCRYPT_MODE, key())
                android.util.Base64.encodeToString(
                    cipher.iv + cipher.doFinal(it.encodeToByteArray()),
                    2,
                )
            }
        check(vault.edit().putString("tokens", encoded).commit())
    }
}
