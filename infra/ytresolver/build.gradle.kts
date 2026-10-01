plugins {
    java
    application
}

repositories {
    mavenCentral()
    // youtube-source and the maintained lavaplayer fork live here.
    maven("https://maven.lavalink.dev/releases")
    maven("https://jitpack.io")
}

dependencies {
    // Same library the Lavalink youtube-plugin wraps. This is the whole point
    // of the service: its client rotation gets past YouTube's bot check on an
    // Iranian datacenter IP where yt-dlp is refused.
    // Keep this current. YouTube rotates its player script and older releases
    // fail at the signature-decipher step with "Problematic YouTube player
    // script" — 1.11.4 (what the Lavalink plugin pins) does exactly that.
    implementation("dev.lavalink.youtube:common:1.18.2")
    implementation("dev.arbjerg:lavaplayer:2.2.2")
    implementation("org.slf4j:slf4j-simple:2.0.13")
}

java {
    toolchain { languageVersion.set(JavaLanguageVersion.of(17)) }
}

application {
    mainClass.set("tandem.Resolver")
}

tasks.jar {
    manifest { attributes["Main-Class"] = "tandem.Resolver" }
    duplicatesStrategy = DuplicatesStrategy.EXCLUDE
    from(configurations.runtimeClasspath.get().map { if (it.isDirectory) it else zipTree(it) })
}
