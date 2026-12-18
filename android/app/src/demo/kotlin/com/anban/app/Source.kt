package com.anban.app

import com.anban.datastore.LocalStore
import com.anban.network.Gateway
import com.anban.testing.Demo

fun source(store: LocalStore): Gateway = Demo()

val demo = true
val homeTab = "chat"
val configured = true
