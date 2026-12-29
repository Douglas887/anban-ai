plugins { kotlin("plugin.serialization") }

dependencies {
    "api"(project(":core:model"))
    "api"(project(":core:common"))
    "api"(project(":core:datastore"))
    "api"("com.squareup.okhttp3:okhttp:4.12.0")
    "implementation"("com.squareup.okhttp3:okhttp-sse:4.12.0")
    "implementation"("com.squareup.retrofit2:retrofit:2.11.0")
    "implementation"("com.squareup.retrofit2:converter-kotlinx-serialization:2.11.0")
    "testImplementation"("com.squareup.okhttp3:mockwebserver:4.12.0")
}
