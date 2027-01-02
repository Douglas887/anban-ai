package com.anban.health

import com.anban.model.*
import java.math.BigDecimal
import java.text.NumberFormat
import java.time.*
import java.time.format.DateTimeFormatter
import java.util.Locale

internal fun localDateLabel(at: String, zone: ZoneId, hourly: Boolean = false): String {
    val instant = runCatching { OffsetDateTime.parse(at).toInstant() }.getOrNull()
    if (instant == null) return runCatching { LocalDate.parse(at).toString() }.getOrDefault("时间未知")
    return instant
        .atZone(zone)
        .format(DateTimeFormatter.ofPattern(if (hourly) "yyyy年M月d日 HH:mm" else "yyyy年M月d日"))
}

internal fun readingLabel(value: String, unit: String): String? {
    val number = value.toBigDecimalOrNull() ?: return null
    if (number.signum() < 0) return null
    fun format(n: BigDecimal) =
        NumberFormat.getNumberInstance(Locale.CHINA).apply { maximumFractionDigits = 2 }.format(n)
    return when (unit) {
        "min" -> {
            val (hours, minutes) = number.divideAndRemainder(BigDecimal(60))
            when {
                hours.signum() == 0 -> "${format(minutes)} 分钟"
                minutes.signum() == 0 -> "${format(hours)} 小时"
                else -> "${format(hours)} 小时 ${format(minutes)} 分钟"
            }
        }
        "steps" -> "${format(number)} 步"
        "bpm" -> "${format(number)} 次/分钟"
        else -> "${format(number)} $unit".trim()
    }
}

internal data class TrendRow(val date: String, val reading: String?, val status: String)

internal fun trendRows(data: Obj, zone: ZoneId): List<TrendRow> {
    val rows =
        data.list("points").map { p ->
            val date = localDateLabel(p.str("at"), zone, data.str("granularity") == "hour")
            val status = p.str("status")
            val reading =
                if (status == "missing") null else readingLabel(p.str("value"), data.str("unit"))
            TrendRow(date, reading, status)
        }
    return if (rows.none { it.reading != null }) emptyList() else rows
}
