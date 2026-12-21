package com.anban.app

import com.anban.datastore.LocalStore
import com.anban.network.Backend
import com.anban.network.Gateway

fun source(store: LocalStore): Gateway = Backend(BuildConfig.API, store)

val demo = false
val homeTab =
    if (BuildConfig.DEBUG && BuildConfig.API.startsWith("https://localhost:")) "health" else "chat"
val configured
    get() = BuildConfig.API.isNotEmpty()
