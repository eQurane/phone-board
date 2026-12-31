import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val panelAssets = layout.buildDirectory.dir("generated/panelAssets")
val syncPanelWeb by tasks.registering(Sync::class) {
    from(layout.projectDirectory.dir("../../web/dist/panel"))
    into(panelAssets.map { it.dir("panel") })
}
val panelIndex = layout.projectDirectory.file("../../web/dist/panel/index.html")

android {
    namespace = "dev.phoneboard.panel"
    compileSdk = 35
    buildToolsVersion = "35.0.0"

    defaultConfig {
        applicationId = "dev.phoneboard.panel"
        minSdk = 26
        targetSdk = 35
        versionCode = 8
        versionName = "0.8.0"
    }

    // Android keeps the pairing and WebView storage under the installed application ID.
    flavorDimensions += "installation"
    productFlavors {
        create("board") { dimension = "installation" }
        create("upgrade") {
            dimension = "installation"
            applicationId = "dev.phonebox.panel"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    sourceSets.getByName("main").assets.srcDir(panelAssets)
}

kotlin {
    compilerOptions.jvmTarget = JvmTarget.JVM_17
}

tasks.named("preBuild") {
    dependsOn(syncPanelWeb)
    doFirst {
        check(panelIndex.asFile.exists()) { "Build web/ before assembling the Android application" }
    }
}

// Exercise the actual agent even when only the Rust side has changed.
tasks.withType<Test>().configureEach {
    val agent = providers.environmentVariable("PHONEBOARD_EXE")
    if (agent.isPresent) inputs.file(agent.get())
    outputs.upToDateWhen { !agent.isPresent }
}

dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250107")
}
