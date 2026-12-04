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
GRADLE

export ONESA_DRONE_FOOJAY_REPOSITORY="$repository"
output="$work/gradle.log"
if ONESA_DRONE_KOTLIN_MARKER_RETRY=0 bash "$gradle" --init-script "$work/foojay.gradle" "$@" 2>&1 | tee "$output"; then
  exit 0
else
  status=$?
fi

# Both resolver paths have failed on cold runners. Keep the normal marker path
# first and retry once only for the locked included build's pre-compile error.
if grep -Eq '/node_modules/@react-native/gradle-plugin/build\.gradle\.kts' "$output" &&
   grep -Fq "could not resolve plugin artifact 'org.jetbrains.kotlin.jvm:org.jetbrains.kotlin.jvm.gradle.plugin:2.2.0'" "$output"; then
  printf '%s\n' 'Retrying the locked React Native Kotlin plugin through its canonical implementation.'
  ONESA_DRONE_KOTLIN_MARKER_RETRY=1 bash "$gradle" --init-script "$work/foojay.gradle" "$@"
else
  exit "$status"
fi
