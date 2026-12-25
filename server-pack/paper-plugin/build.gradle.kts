// Paper-плагин моста Maincraft (Bridge Protocol v1). Java 21, Paper 1.21.1.
//
// Обычная сборка: paper-api берётся из репозитория PaperMC.
//   ./gradlew build            (Windows: gradlew.bat build)
// Сборка без доступа к repo.papermc.io (облако, CI): API и его зависимости — из библиотек скачанной
// сборки Paper (server-pack/scripts/fetch-paper.mjs раскладывает их):
//   gradle build -PpaperLibs=../.cache/paper-1.21.1-133/libraries
plugins {
    java
}

group = "maincraft"
version = "0.6.1"

val paperApi = "io.papermc.paper:paper-api:1.21.1-R0.1-SNAPSHOT"
val paperLibs: String? = providers.gradleProperty("paperLibs").orNull

// Зеркало Maven Central — раньше самого Central: scripts/build-plugin.sh задаёт его, когда скачать из Central не вышло.
val mavenMirror: String? = providers.gradleProperty("mavenMirror").orNull

repositories {
    if (mavenMirror != null) maven(mavenMirror)
    mavenCentral()
    if (paperLibs == null) maven("https://repo.papermc.io/repository/maven-public/")
}

dependencies {
    if (paperLibs != null) {
        val libs = fileTree(paperLibs) { include("**/*.jar") }
        compileOnly(libs)
        testImplementation(libs)
        // аннотации API (@Contract, @ApiStatus) в сборке сервера не лежат: без них javac предупреждает, а -Werror
        compileOnly("org.jetbrains:annotations:24.1.0")
        testCompileOnly("org.jetbrains:annotations:24.1.0")
    } else {
        compileOnly(paperApi)
        testImplementation(paperApi)
    }
    testImplementation(platform("org.junit:junit-bom:5.11.3"))
    testImplementation("org.junit.jupiter:junit-jupiter")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}

tasks.withType<JavaCompile>().configureEach {
    options.release.set(21)
    options.encoding = "UTF-8"
    options.compilerArgs.addAll(listOf("-Xlint:all", "-Xlint:-processing", "-Xlint:-serial", "-Werror"))
}

tasks.test {
    useJUnitPlatform()
    // упавший тест — с именем и причиной и в тихом режиме (-q, так собирает scripts/build-plugin.sh): без этого там
    // видно только «72 tests completed, 1 failed»
    for (log in listOf(testLogging, testLogging.quiet)) {
        log.events("failed")
        log.exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
    }
}

tasks.processResources {
    // версия — вход задачи: без этого Gradle считал ресурсы актуальными после смены версии, и в jar 0.5.0
    // оставался plugin.yml с version: 0.4.0 (найдено staging-установкой в M9)
    val pluginVersion = project.version.toString()
    inputs.property("version", pluginVersion)
    filesMatching("plugin.yml") { expand("version" to pluginVersion) }
}

// jar воспроизводим: из тех же исходников тем же JDK — тот же SHA-256 (staging не плодит выпуски от пересборки,
// а jar на сервере можно сверить со сборкой коммита)
tasks.withType<AbstractArchiveTask>().configureEach {
    isPreserveFileTimestamps = false
    isReproducibleFileOrder = true
}

tasks.jar {
    archiveFileName.set("MaincraftBridge-${project.version}.jar")
    // плагин пользуется только API, классов сервера в нём нет: Paper не переназначает его и не строит
    // для этого обфусцированную копию сервера (~4 с и место на диске при первом запуске)
    manifest { attributes("paperweight-mappings-namespace" to "mojang") }
}
