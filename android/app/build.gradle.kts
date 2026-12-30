plugins {
    id("com.android.application") version "9.3.0"
}

android {
    namespace = "io.github.aryanyadav215.daymark"
    compileSdk {
        version = release(37)
    }
    defaultConfig {
        applicationId = "io.github.aryanyadav215.daymark"
        minSdk = 24
        targetSdk = 36
        versionCode = 4
        versionName = "1.1.1"
    }
}

dependencies {
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.8.0")
}
