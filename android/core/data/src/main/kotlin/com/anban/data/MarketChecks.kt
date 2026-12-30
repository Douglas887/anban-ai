package com.anban.data

sealed interface MarketRoute {
    data class Open(val name: String) : MarketRoute
    data object Choose : MarketRoute
    data object Unavailable : MarketRoute
}

fun marketRoute(installer: String?, handlers: List<String>): MarketRoute {
    val stores = handlers.filter(String::isNotBlank).distinct()
    return when {
        stores.isEmpty() -> MarketRoute.Unavailable
        installer != null && installer in stores -> MarketRoute.Open(installer)
        stores.size == 1 -> MarketRoute.Open(stores.single())
        else -> MarketRoute.Choose
    }
}

/** A local reminder to visit the store. Only the store knows whether an update is available. */
data class MarketReminders(val enabled: Boolean? = null, val lastVisit: Long = 0L) {
    fun shouldIntroduce(upgraded: Boolean) = upgraded && enabled == null
    fun due(now: Long) = enabled == true && now - lastVisit >= 30L * 86_400_000
}
