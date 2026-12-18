import com.android.build.api.dsl.CommonExtension

plugins {
    id("com.android.application") version "8.8.2" apply false
    id("com.android.library") version "8.8.2" apply false
    kotlin("android") version "2.0.21" apply false
    kotlin("plugin.compose") version "2.0.21" apply false
    kotlin("plugin.serialization") version "2.0.21" apply false
    id("com.google.devtools.ksp") version "2.0.21-1.0.28" apply false
    id("com.google.dagger.hilt.android") version "2.53.1" apply false
}

subprojects {
    if (path == ":core" || path == ":feature") return@subprojects
    val ui = path.startsWith(":feature:") || name in listOf("designsystem", "app")
    apply(plugin = if (name == "app") "com.android.application" else "com.android.library")
    apply(plugin = "org.jetbrains.kotlin.android")
    if (ui) apply(plugin = "org.jetbrains.kotlin.plugin.compose")
    (extensions.getByName("android") as CommonExtension<*, *, *, *, *, *>).apply {
        namespace = "com.anban." + project.name
        compileSdk = 35
        defaultConfig {
            minSdk = 26
            testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        }
        compileOptions {
            sourceCompatibility = JavaVersion.VERSION_17
            targetCompatibility = JavaVersion.VERSION_17
        }
        buildFeatures.compose = ui
    }
    dependencies {
        "testImplementation"("junit:junit:4.13.2")
        if (ui) {
            "implementation"(platform("androidx.compose:compose-bom:2025.02.00"))
            "implementation"("androidx.compose.material3:material3")
            "implementation"("androidx.compose.material:material-icons-core")
            "implementation"("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
        }
        if (path.startsWith(":feature:")) {
            listOf("designsystem", "data").forEach { "implementation"(project(":core:$it")) }
        }
    }
}
