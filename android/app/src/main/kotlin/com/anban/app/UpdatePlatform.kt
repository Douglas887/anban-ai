package com.anban.app

import android.app.Application
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import androidx.core.content.FileProvider
import com.anban.data.*
import com.anban.network.Updates
import java.io.File
import java.util.zip.ZipFile
import kotlinx.coroutines.*

internal data class AppVersion(val name: String, val code: Long) {
    override fun toString() = "$name ($code)"
}

@Suppress("DEPRECATION")
private fun PackageInfo.code() =
    if (Build.VERSION.SDK_INT >= 28) longVersionCode else versionCode.toLong()

@Suppress("DEPRECATION")
private fun PackageInfo.certificates() =
    if (Build.VERSION.SDK_INT >= 28) signingInfo?.apkContentsSigners?.toSet()
    else signatures?.toSet()

@Suppress("DEPRECATION")
internal fun Context.version(): AppVersion {
    val info = packageManager.getPackageInfo(packageName, 0)
    return AppVersion(info.versionName.orEmpty(), info.code())
}

@Suppress("DEPRECATION")
internal fun Context.inspectUpdate(file: File, expectedCode: Long) {
    val flags =
        if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES
        else PackageManager.GET_SIGNATURES
    val current = packageManager.getPackageInfo(packageName, flags)
    val update =
        packageManager.getPackageArchiveInfo(file.absolutePath, flags)
            ?: throw PackageRejected("无法读取安装包，请重新下载")
    if (
        update.packageName != packageName ||
            update.code() != expectedCode ||
            expectedCode <= current.code()
    )
        throw PackageRejected("安装包与当前应用或目标版本不匹配")
    val signers = current.certificates()
    if (signers.isNullOrEmpty() || update.certificates() != signers)
        throw PackageRejected("安装包签名不匹配，请联系发布方")
    val app = update.applicationInfo ?: throw PackageRejected("安装包信息不完整")
    if (app.minSdkVersion > Build.VERSION.SDK_INT || !update.splitNames.isNullOrEmpty())
        throw PackageRejected("新版暂不支持当前系统")
    ZipFile(file).use { zip ->
        val abis =
            zip.entries()
                .asSequence()
                .map { it.name }
                .filter { it.startsWith("lib/") && it.endsWith(".so") }
                .map { it.substringAfter("lib/").substringBefore('/') }
                .toSet()
        if (abis.isNotEmpty() && Build.SUPPORTED_ABIS.none { it in abis })
            throw PackageRejected("新版暂不支持此设备架构")
    }
}

internal fun Context.metered(): Boolean {
    val cm = getSystemService(ConnectivityManager::class.java) ?: return true
    val network = cm.getNetworkCapabilities(cm.activeNetwork) ?: return true
    return cm.isActiveNetworkMetered || network.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
}

internal fun Context.installIntent(file: File): Intent {
    val uri = FileProvider.getUriForFile(this, "$packageName.updates", file)
    return Intent(Intent.ACTION_VIEW)
        .setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
}

internal fun Application.directUpdates(code: Long): AppUpdates? {
    if (!BuildConfig.DIRECT_UPDATES || demo || BuildConfig.DEBUG) return null
    return AppUpdates(
        CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
        code,
        Updates(BuildConfig.API),
        Preferences(this),
        File(cacheDir, "updates"),
        ::inspectUpdate,
    )
}

private class Preferences(context: Context) : UpdateStore {
    private val prefs = context.getSharedPreferences("direct-updates", Context.MODE_PRIVATE)
    override var history =
        UpdateHistory(
            consent = prefs.getBoolean("consent", false),
            lastSuccess = prefs.getLong("lastSuccess", 0),
            autoAfter = prefs.getLong("autoAfter", 0),
            retryAfter = prefs.getLong("retryAfter", 0),
            snoozedCode = prefs.getLong("snoozedCode", 0),
            snoozeUntil = prefs.getLong("snoozeUntil", 0),
            recheck = prefs.getBoolean("recheck", false),
            pending = prefs.getLong("pending", 0),
            pendingDigest = prefs.getString("pendingDigest", "").orEmpty(),
        )
        set(value) {
            field = value
            prefs
                .edit()
                .putBoolean("consent", value.consent)
                .putLong("lastSuccess", value.lastSuccess)
                .putLong("autoAfter", value.autoAfter)
                .putLong("retryAfter", value.retryAfter)
                .putLong("snoozedCode", value.snoozedCode)
                .putLong("snoozeUntil", value.snoozeUntil)
                .putBoolean("recheck", value.recheck)
                .putLong("pending", value.pending)
                .putString("pendingDigest", value.pendingDigest)
                .apply()
        }
}
