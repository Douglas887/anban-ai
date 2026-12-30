package com.anban.app

import android.app.Application
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.widget.Toast
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import com.anban.data.MarketReminders
import com.anban.data.MarketRoute
import com.anban.data.marketRoute
import com.anban.designsystem.Hint
import com.anban.designsystem.Link
import com.anban.designsystem.Primary

internal class MarketUpdates(private val app: Application) {
    private val prefs = app.getSharedPreferences("market-reminders", Context.MODE_PRIVATE)
    var reminders by mutableStateOf(
        MarketReminders(
            enabled = if (prefs.contains("enabled")) prefs.getBoolean("enabled", false) else null,
            lastVisit = prefs.getLong("visited", 0),
        )
    )
        private set

    @Suppress("DEPRECATION")
    val upgraded = app.packageManager.getPackageInfo(app.packageName, 0).run {
        lastUpdateTime > firstInstallTime
    }

    fun configure(enabled: Boolean) {
        reminders = MarketReminders(enabled, System.currentTimeMillis())
        prefs.edit().putBoolean("enabled", enabled).putLong("visited", reminders.lastVisit).apply()
    }

    @Suppress("DEPRECATION")
    private fun installer(): String? = runCatching {
        val pm = app.packageManager
        if (Build.VERSION.SDK_INT >= 30) pm.getInstallSourceInfo(app.packageName).installingPackageName
        else pm.getInstallerPackageName(app.packageName)
    }.getOrNull()

    @Suppress("DEPRECATION")
    fun open(context: Context, choose: Boolean = false) {
        val listing = Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + app.packageName))
        val stores = try {
            app.packageManager.queryIntentActivities(listing, PackageManager.MATCH_DEFAULT_ONLY)
                .filter { it.activityInfo.exported && it.activityInfo.packageName != app.packageName }
                .map { it.activityInfo.packageName }
        } catch (_: SecurityException) {
            emptyList()
        }
        val route = marketRoute(if (choose) null else installer(), stores)
        fun launch(intent: Intent) = try {
            context.startActivity(intent)
            true
        } catch (_: ActivityNotFoundException) {
            false
        } catch (_: SecurityException) {
            false
        }

        val opened = when (route) {
            MarketRoute.Unavailable -> false
            MarketRoute.Choose -> launch(Intent.createChooser(listing, "选择应用商店"))
            is MarketRoute.Open ->
                launch(Intent(listing).setPackage(route.name)) ||
                    (stores.any { it != route.name } &&
                        launch(Intent.createChooser(listing, "选择其他应用商店")))
        }
        if (opened) {
            configure(reminders.enabled == true)
        } else {
            Toast.makeText(context, "无法打开应用商店，请在原安装商店搜索「安伴」", Toast.LENGTH_LONG).show()
        }
    }
}

@Composable
internal fun MarketSettings(market: MarketUpdates) {
    val context = LocalContext.current
    Primary("去应用商店检查更新") { market.open(context) }
    Link("选择其他应用商店") { market.open(context, choose = true) }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text("每 30 天提醒我检查更新", Modifier.weight(1f))
        Switch(checked = market.reminders.enabled == true, onCheckedChange = market::configure)
    }
    Hint("提醒仅在本机生成。可用版本及自动更新由应用商店管理。")
}

@Composable
internal fun MarketReminder(market: MarketUpdates) {
    val context = LocalContext.current
    val settings = market.reminders
    if (settings.shouldIntroduce(market.upgraded)) {
        AlertDialog(
            onDismissRequest = { market.configure(false) },
            title = { Text("以后如何更新安伴？") },
            text = { Text("可在「我的 → 设置 → 关于安伴」打开原安装商店。是否每 30 天提醒你去商店检查一次？") },
            confirmButton = { Link("开启提醒") { market.configure(true) } },
            dismissButton = { Link("暂不开启") { market.configure(false) } },
        )
    } else if (settings.due(System.currentTimeMillis())) {
        AlertDialog(
            onDismissRequest = { market.configure(true) },
            title = { Text("检查应用更新") },
            text = { Text("距离上次提醒或打开商店已有 30 天。是否前往应用商店查看安伴的最新版本？") },
            confirmButton = {
                Link("打开商店") {
                    market.configure(true)
                    market.open(context)
                }
            },
            dismissButton = { Link("跳过本次") { market.configure(true) } },
        )
    }
}
