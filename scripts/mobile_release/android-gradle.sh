#!/usr/bin/env bash
set -euo pipefail

gradle=${1:?Provide the Gradle executable}
shift
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/onesa-drone-foojay.XXXXXX")
trap 'rm -rf -- "$work"' EXIT
repository="$work/repository"

# The React Native included build requires this settings plugin even with a
# preinstalled JDK. Seed just the locked plugin before invoking Gradle so a cold
# build does not depend on Gradle's first request to the Plugin Portal succeeding.
download() {
  local artifact=$1 expected=$2 actual target
  target="$repository/$artifact"
  mkdir -p -- "$(dirname "$target")"
  curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
    --connect-timeout 10 --max-time 45 --retry 2 --retry-max-time 60 \
    --output "$target" "https://plugins.gradle.org/m2/$artifact"
  actual=$(shasum -a 256 "$target")
  if [[ ${actual%% *} != "$expected" ]]; then
    printf 'Gradle plugin checksum mismatch for %s\n' "${artifact##*/}" >&2
    return 1
  fi
}

marker=org.gradle.toolchains.foojay-resolver-convention.gradle.plugin
module=org/gradle/toolchains/foojay-resolver/1.0.0/foojay-resolver-1.0.0
download "org/gradle/toolchains/foojay-resolver-convention/$marker/1.0.0/$marker-1.0.0.pom" \
  f133249a18754ae6a1d2701d00d849b1afba7b0683ddb5fc1b18a70071cec2fa
download "$module.pom" 9bc48b49e422d9edabc396ac18d8b041dfc22212d7fae8e35667d285d481029a
download "$module.module" 6190cf0e42e664c11e1ac0a785699ab02b549cea34392c679f36d8a2c550fcb9
download "$module.jar" 78b86a47dfdf7697c9bd15da78983fd80da7247d6e02fc106bdf07e0388b60a8

cat > "$work/foojay.gradle" <<'GRADLE'
gradle.beforeSettings { settings ->
    // Leave the implicit plugin repositories of the app and other included builds intact.
    if (!settings.settingsDir.toPath().endsWith('node_modules/@react-native/gradle-plugin')) {
        return
    }
    if (System.getenv('ONESA_DRONE_KOTLIN_MARKER_RETRY') == '1') {
        settings.pluginManagement.resolutionStrategy.eachPlugin {
            // The locked marker selects this same JetBrains implementation.
            if (requested.id.id == 'org.jetbrains.kotlin.jvm' && requested.version == '2.2.0') {
                useModule('org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.0')
            }
        }
    }
    settings.pluginManagement.repositories.maven {
        name = 'OnesaDronePinnedFoojay'
        url = new File(System.getenv('ONESA_DRONE_FOOJAY_REPOSITORY')).toURI()
        content {
            includeVersion('org.gradle.toolchains.foojay-resolver-convention',
                'org.gradle.toolchains.foojay-resolver-convention.gradle.plugin', '1.0.0')
            includeVersion('org.gradle.toolchains', 'foojay-resolver', '1.0.0')
        }
    }
}

// Maven Central has refused hosted runners outright (HTTP 429 on every request).
// Gradle stops at such an answer instead of trying the next repository, so even
// the locked Kotlin plugin then reads as "not found". Only when the wrapper has
// seen Central refuse this runner, resolve Maven Central's coordinates from
// Google's public Maven Central mirror. This block comes after the pinned Foojay
// repository so that repository still answers first for its locked plugin.
if (System.getenv('ONESA_DRONE_MAVEN_CENTRAL_MIRROR') == '1') {
    def mirror = new URI('https://maven-central.storage-download.googleapis.com/maven2/')
    def useMirror = { repositories ->
        repositories.withType(MavenArtifactRepository).configureEach { repository ->
            def url = repository.url
            if (url.scheme == 'https' && url.host in ['repo.maven.apache.org', 'repo1.maven.org'] &&
                    url.path.replaceAll('/+$', '') == '/maven2') {
                repository.url = mirror
            }
        }
    }
    gradle.beforeSettings { settings ->
        def plugins = settings.pluginManagement.repositories
        useMirror(settings.buildscript.repositories)
        useMirror(plugins)
        useMirror(settings.dependencyResolutionManagement.repositories)
        // The Plugin Portal answers every artifact it does not host with a redirect
        // to Maven Central, so the mirror must be asked before it. Settings that
        // declare no plugin repositories use Gradle's implicit Plugin Portal; keep
        // it unless the settings declare their own.
        plugins.maven {
            name = 'OnesaDroneMavenCentralMirror'
            url = mirror
        }
        def portal = plugins.gradlePluginPortal()
        plugins.whenObjectAdded { repository ->
            if (!repository.is(portal)) {
                plugins.remove(portal)
            }
        }
    }
    gradle.beforeProject { project ->
        useMirror(project.buildscript.repositories)
        useMirror(project.repositories)
    }
}
GRADLE

# Pauses (seconds) before each retry of the locked Kotlin plugin; one to five.
read -r -a delays <<<"${ONESA_DRONE_KOTLIN_RETRY_DELAYS:-0 30 90}"
if (( ${#delays[@]} < 1 || ${#delays[@]} > 5 )); then
  printf 'Invalid Kotlin plugin retry delay: %s\n' "${ONESA_DRONE_KOTLIN_RETRY_DELAYS:-}" >&2; exit 2
fi
for delay in "${delays[@]}"; do
  [[ $delay =~ ^[0-9]{1,3}$ ]] || { printf 'Invalid Kotlin plugin retry delay: %s\n' "$delay" >&2; exit 2; }
done

export ONESA_DRONE_FOOJAY_REPOSITORY="$repository"
output="$work/gradle.log"

# Print only the HTTP status of the exact locked Kotlin plugin files Gradle asks
# for, so a refusing repository is distinguishable from Gradle's own cache.
probe() {
  local code
  code=$(curl --silent --location --proto '=https' --proto-redir '=https' --connect-timeout 10 \
    --max-time 15 --write-out '%{http_code}' --output /dev/null "$1" 2>/dev/null) || true
  [[ $code =~ ^[0-9]{3}$ ]] || code=000
  printf '%s' "$code"
}
kotlin=org/jetbrains/kotlin
probe_repositories() {
  local marker=org.jetbrains.kotlin.jvm.gradle.plugin
  printf 'Kotlin plugin repository HTTP status: Maven Central marker %s, implementation %s; Gradle Plugin Portal implementation %s.\n' \
    "$(probe "https://repo.maven.apache.org/maven2/$kotlin/jvm/$marker/2.2.0/$marker-2.2.0.pom")" \
    "$(probe "https://repo.maven.apache.org/maven2/$kotlin/kotlin-gradle-plugin/2.2.0/kotlin-gradle-plugin-2.2.0.pom")" \
    "$(probe "https://plugins.gradle.org/m2/$kotlin/kotlin-gradle-plugin/2.2.0/kotlin-gradle-plugin-2.2.0.pom")"
}

# Use Google's Maven Central mirror for the rest of this run, saying why once.
# An operator may preset ONESA_DRONE_MAVEN_CENTRAL_MIRROR=1 to use it throughout.
use_mirror() {
  if [[ ${ONESA_DRONE_MAVEN_CENTRAL_MIRROR:-0} != 1 ]]; then
    export ONESA_DRONE_MAVEN_CENTRAL_MIRROR=1
    printf "Maven Central refused this runner (%s); resolving Maven Central coordinates from Google's Maven Central mirror.\n" "$1"
  fi
}

# Maven Central answers with these statuses when it refuses a runner rather than
# lacking a file. A 000 (no answer) keeps Central: Gradle retries transport
# failures itself.
use_mirror_if_central_refuses() {
  local code
  if [[ ${ONESA_DRONE_MAVEN_CENTRAL_MIRROR:-0} != 1 ]]; then
    code=$(probe "https://repo.maven.apache.org/maven2/$kotlin/kotlin-gradle-plugin/2.2.0/kotlin-gradle-plugin-2.2.0.pom")
    if [[ $code == 403 || $code == 429 || $code =~ ^5[0-9]{2}$ ]]; then
      use_mirror "HTTP $code"
    fi
  fi
}

# Gradle's burst of requests can trip a rate limit that a single probe does not.
central_refused_in_output() {
  grep -Eq "https://repo1?\.maven(\.apache)?\.org/maven2/[^' ]*'?\.? Received status code (403|429|5[0-9]{2}) from server" "$output"
}

use_mirror_if_central_refuses

# Gradle retries timeouts and transient HTTP statuses itself; give cold runners
# more attempts with a longer exponential pause than its defaults.
network=(-Dorg.gradle.internal.network.retry.max.attempts=6
  -Dorg.gradle.internal.network.retry.initial.backOff=2000)
if ONESA_DRONE_KOTLIN_MARKER_RETRY=0 bash "$gradle" --init-script "$work/foojay.gradle" "${network[@]}" "$@" 2>&1 | tee "$output"; then
  exit 0
else
  status=$?
fi

kotlin_plugin_unresolved() {
  grep -Eq '/node_modules/@react-native/gradle-plugin/build\.gradle\.kts' "$output" &&
    grep -Eq "could not resolve plugin artifact 'org\.jetbrains\.kotlin(\.jvm:org\.jetbrains\.kotlin\.jvm\.gradle\.plugin|:kotlin-gradle-plugin):2\.2\.0'" "$output"
}

# Both resolver paths have failed on cold runners while the plugin repositories
# briefly refused requests. Keep the normal marker path first, then retry only the
# locked included build's pre-compile resolution error, or a Maven Central refusal,
# through the canonical implementation after bounded pauses. Every other failure
# keeps its own status.
# Retries refresh dependencies: Gradle remembers a module reported missing, so an
# unrefreshed retry can fail within seconds without asking a repository again.
for index in "${!delays[@]}"; do
  kotlin_plugin_unresolved || central_refused_in_output || exit "$status"
  extra=(--refresh-dependencies)
  # The final attempt records the resolution cause chain for the next diagnosis.
  if (( index == ${#delays[@]} - 1 )); then extra+=(--stacktrace); fi
  printf 'Retrying the locked React Native Kotlin plugin through its canonical implementation after %ss (%d/%d).\n' \
    "${delays[index]}" "$((index + 1))" "${#delays[@]}"
  sleep "${delays[index]}"
  probe_repositories
  if central_refused_in_output; then
    use_mirror "Gradle received a refusal status"
  else
    use_mirror_if_central_refuses
  fi
  if ONESA_DRONE_KOTLIN_MARKER_RETRY=1 bash "$gradle" --init-script "$work/foojay.gradle" "${network[@]}" "${extra[@]}" "$@" 2>&1 | tee "$output"; then
    exit 0
  else
    status=$?
  fi
done
exit "$status"
