import java.util.Properties

plugins {
    id("com.android.application")
    id("com.google.devtools.ksp")
    id("com.google.dagger.hilt.android")
}

val localProperties = Properties().apply {
    val file = rootProject.file("local.properties")
    if (file.isFile) file.inputStream().use { load(it) }
}
fun buildProperty(name: String): String =
    (findProperty(name) as String?) ?: localProperties.getProperty(name).orEmpty()

android {
    defaultConfig {
        applicationId = "com.anban.health"
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"
    }
    buildFeatures.buildConfig = true
    signingConfigs {
        create("release") {
            storeFile = file(buildProperty("anbanStoreFile"))
            storePassword = buildProperty("anbanStorePassword")
            keyAlias = buildProperty("anbanKeyAlias")
            keyPassword = buildProperty("anbanKeyPassword")
        }
    }
    buildTypes {
        getByName("release") {
            signingConfig = signingConfigs.getByName("release")
            isMinifyEnabled = false
        }
    }
    // Opt-in loopback TLS for an isolated backend. Only liveDebug trusts this local certificate.
    providers.gradleProperty("anbanLoopbackTls").orNull?.let { directory ->
        require(buildProperty("anbanApi").matches(Regex("https://localhost:[0-9]+")))
        sourceSets.maybeCreate("liveDebug").apply {
            manifest.srcFile("../tools/loopback/AndroidManifest.xml")
            res.srcDir("../tools/loopback/res")
            res.srcDir(file(directory).resolve("res"))
        }
    }
    flavorDimensions += "source"
    productFlavors {
        create("demo") {
            dimension = "source"
            applicationIdSuffix = ".demo"
        }
        create("live") {
            dimension = "source"
            val url = buildProperty("anbanApi")
            require(url.isEmpty() || url.matches(Regex("https://[a-zA-Z0-9.-]+(:[0-9]+)?/?")))
            buildConfigField("String", "API", "\"$url\"")
        }
    }
}

dependencies {
    "implementation"(project(":core:designsystem"))
    "implementation"(project(":core:data"))
    "implementation"("androidx.navigation:navigation-compose:2.8.8")
    "implementation"("com.google.dagger:hilt-android:2.53.1")
    "ksp"("com.google.dagger:hilt-compiler:2.53.1")
    rootProject.project(":feature").subprojects.forEach { "implementation"(it) }
    "demoImplementation"(project(":core:testing"))
    "androidTestImplementation"(platform("androidx.compose:compose-bom:2025.02.00"))
    "androidTestImplementation"("androidx.compose.ui:ui-test-junit4")
    "androidTestImplementation"("androidx.test.ext:junit:1.2.1")
    "debugImplementation"("androidx.compose.ui:ui-test-manifest")
}
