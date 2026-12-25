dependencies {
    "api"(platform("androidx.compose:compose-bom:2025.02.00"))
    "api"("androidx.compose.material:material-icons-extended")
    "implementation"(project(":core:data"))
    "implementation"(project(":core:model"))
    "api"("io.coil-kt:coil-compose:2.7.0")
    "api"("androidx.activity:activity-compose:1.10.1")
}
