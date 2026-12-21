plugins { id("com.google.devtools.ksp") }

ksp { arg("room.schemaLocation", "$projectDir/schemas") }

dependencies {
    "api"("androidx.room:room-runtime:2.6.1")
    "implementation"("androidx.room:room-ktx:2.6.1")
    "ksp"("androidx.room:room-compiler:2.6.1")
}
