"""Synthetic native-output adversaries; no SDK, device, signer or network is invoked."""

import copy
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import stat
import struct
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import zipfile

from scripts import mobile_native_compile as native


def executable(*, platform=7, cpu=0x0100000C, signing=None):
    commands = [struct.pack("<6I", 0x32, 24, platform, 0, 0, 0)]
    signature = b""
    if signing is not None:
        directory = struct.pack(">11I", 0xFADE0C02, 44, 0x20400, 2 if signing == "ad-hoc" else 0,
                                0, 0, 0, 0, 0, 0, 0)
        signature = struct.pack(">5I", 0xFADE0CC0, 64, 1, 0, 20) + directory
        commands.append(struct.pack("<4I", 0x1D, 16, 72, len(signature)))
    length = sum(map(len, commands))
    header = struct.pack("<8I", 0xFEEDFACF, cpu, 0, 2, len(commands), length, 0, 0)
    return header + b"".join(commands) + signature


class NativeOutputTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def test_gradle_download_timeout_keeps_the_locked_distribution_and_checksum(self):
        wrapper = self.root / "gradle-wrapper.properties"
        original = (
            "distributionUrl=https\\://services.gradle.org/distributions/gradle-9.4.1-bin.zip\n"
            "networkTimeout=10000\nvalidateDistributionUrl=true\n"
        )
        wrapper.write_text(original)
        native.pin_gradle_wrapper(wrapper)
        updated = wrapper.read_text()
        self.assertEqual(updated.count("networkTimeout="), 1)
        self.assertIn("networkTimeout=60000\n", updated)
        self.assertIn(original.splitlines()[0] + "\n", updated)
        self.assertIn("validateDistributionUrl=true\n", updated)
        self.assertTrue(updated.endswith("distributionSha256Sum=" + native.GRADLE_SHA256 + "\n"))
        invalid = (
            original.replace("9.4.1", "9.4.2"),
            original.replace("networkTimeout=10000\n", ""),
            original.replace("networkTimeout=10000", "networkTimeout=0"),
            original + "networkTimeout=10000\n",
            original + "networkTimeout=999999\n",
            original + "distributionSha256Sum=" + "a" * 64 + "\n",
        )
        for value in invalid:
            with self.subTest(value=value):
                wrapper.write_text(value)
                with self.assertRaises(ValueError):
                    native.pin_gradle_wrapper(wrapper)
                self.assertEqual(wrapper.read_text(), value)

    def test_android_workflow_retries_only_bounded_transport_failures(self):
        workflow = (native.ROOT / ".github/workflows/verify.yml").read_text()
        match = re.search(
            r"      - name: 'Release requirement: Compile arm64 Android debug application'\n"
            r"        working-directory: frontend/drone/mobile\n        run: \|\n"
            r"((?:          .*\n)+)", workflow,
        )
        self.assertIsNotNone(match)
        script = "\n".join(line[10:] for line in match.group(1).splitlines())
        mobile = self.root / "frontend/drone/mobile"
        (mobile / "android").mkdir(parents=True)
        bootstrap = self.root / "scripts/mobile_release/android-gradle.sh"
        bootstrap.parent.mkdir(parents=True)
        bootstrap.write_text('#!/bin/bash\nset -euo pipefail\ntest "$1" = android/gradlew\nexec bash "$@"\n')
        tools = self.root / "tools"
        tools.mkdir()
        sleep = tools / "sleep"
        sleep.write_text("#!/bin/sh\nexit 0\n")
        sleep.chmod(0o755)
        gradle = mobile / "android/gradlew"
        gradle.write_text('''#!/bin/bash
count=0
if [ -f "$RUNNER_TEMP/attempt-count" ]; then count=$(cat "$RUNNER_TEMP/attempt-count"); fi
count=$((count + 1))
printf '%s' "$count" > "$RUNNER_TEMP/attempt-count"
case "$TEST_SCENARIO" in
  success) exit 0 ;;
  retry-success)
    if [ "$count" -gt 1 ]; then exit 0; fi
    echo 'java.net.SocketTimeoutException: Read timed out'; exit 9 ;;
  compiler-error) echo 'Compilation failed: invalid source'; exit 7 ;;
  persistent-network) echo 'Received status code 504 from server'; exit 9 ;;
esac
exit 99
''')
        gradle.chmod(0o755)
        for scenario, status, attempts in (
            ("success", 0, 1), ("retry-success", 0, 2),
            ("compiler-error", 7, 1), ("persistent-network", 9, 3),
        ):
            with self.subTest(scenario=scenario):
                output = self.root / scenario
                output.mkdir()
                result = subprocess.run(
                    ["bash", "-eo", "pipefail", "-c", script], cwd=mobile,
                    env={**os.environ, "PATH": str(tools) + os.pathsep + os.environ["PATH"],
                         "RUNNER_TEMP": str(output), "TEST_SCENARIO": scenario},
                    capture_output=True, text=True, timeout=10,
                )
                self.assertEqual(result.returncode, status, result.stdout + result.stderr)
                self.assertEqual(int((output / "attempt-count").read_text()), attempts)

    def test_locked_react_native_kotlin_plugin_uses_the_versioned_implementation(self):
        wrapper = (native.ROOT / "scripts/mobile_release/android-gradle.sh").read_text()
        init = wrapper.split("<<'GRADLE'\n", 1)[1].split("\nGRADLE", 1)[0]
        scope = "if (!settings.settingsDir.toPath().endsWith('node_modules/@react-native/gradle-plugin')) {\n        return\n    }"
        strategy = "settings.pluginManagement.resolutionStrategy.eachPlugin"
        self.assertLess(init.index(scope), init.index(strategy))
        self.assertLess(init.index("System.getenv('ONESA_DRONE_KOTLIN_MARKER_RETRY') == '1'"),
                        init.index(strategy))
        self.assertRegex(init, r"if \(requested\.id\.id == 'org\.jetbrains\.kotlin\.jvm' && "
                               r"requested\.version == '2\.2\.0'\) \{\s*"
                               r"useModule\('org\.jetbrains\.kotlin:kotlin-gradle-plugin:2\.2\.0'\)\s*\}")

    def test_gradle_retries_only_the_locked_included_build_marker_error(self):
        wrapper = native.ROOT / "scripts/mobile_release/android-gradle.sh"
        tools = self.root / "tools"
        tools.mkdir()
        curl = tools / "curl"
        curl.write_text('#!/bin/bash\nwhile [[ "$1" != --output ]]; do shift; done\ntouch "$2"\n')
        shasum = tools / "shasum"
        fingerprints = re.findall(r"\b[0-9a-f]{64}\b", wrapper.read_text())
        self.assertEqual(len(fingerprints), 4)
        shasum.write_text(f"""#!/bin/bash
case "$3" in
  *foojay-resolver-convention.gradle.plugin-1.0.0.pom) echo {fingerprints[0]};;
  *.pom) echo {fingerprints[1]};;
  *.module) echo {fingerprints[2]};;
  *.jar) echo {fingerprints[3]};;
esac
""")
        gradle = tools / "gradle"
        gradle.write_text("""#!/bin/bash
printf '%s\n' "$ONESA_DRONE_KOTLIN_MARKER_RETRY" >> "$RUNNER_TEMP/attempts"
printf '%s\n' "$*" >> "$RUNNER_TEMP/arguments"
if [[ "$ONESA_DRONE_KOTLIN_MARKER_RETRY" == 1 ]]; then
  retries=$(grep -c '^1$' "$RUNNER_TEMP/attempts")
  if [[ "$SCENARIO" == unresolved && "$retries" -lt "$RECOVER_AT" ]]; then
    echo "/node_modules/@react-native/gradle-plugin/build.gradle.kts"
    echo "could not resolve plugin artifact 'org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.0'"
    exit 9
  fi
  exit "$RETRY_STATUS"
fi
case "$SCENARIO" in
  success) exit 0 ;;
  marker|unresolved)
    echo "/node_modules/@react-native/gradle-plugin/build.gradle.kts"
    echo "could not resolve plugin artifact 'org.jetbrains.kotlin.jvm:org.jetbrains.kotlin.jvm.gradle.plugin:2.2.0'"
    exit 8 ;;
  other) echo "Compilation failed"; exit 7 ;;
esac
""")
        for tool in (curl, shasum, gradle):
            tool.chmod(0o755)
        network = ("-Dorg.gradle.internal.network.retry.max.attempts=6",
                   "-Dorg.gradle.internal.network.retry.initial.backOff=2000")
        for index, (scenario, retry_status, recover_at, expected_status, attempts) in enumerate((
            ("success", 0, 0, 0, ["0"]), ("marker", 0, 0, 0, ["0", "1"]),
            ("marker", 9, 0, 9, ["0", "1"]), ("other", 0, 0, 7, ["0"]),
            # The repositories recover during the bounded retries.
            ("unresolved", 0, 2, 0, ["0", "1", "1"]),
            # Persistent refusal: three paused retries, the last with a cause chain.
            ("unresolved", 0, 99, 9, ["0", "1", "1", "1"]),
        )):
            with self.subTest(scenario=scenario, retry_status=retry_status, recover_at=recover_at):
                output = self.root / str(index)
                output.mkdir()
                result = subprocess.run(
                    ["bash", wrapper, gradle, "assembleDebug"],
                    env={**os.environ, "PATH": str(tools) + os.pathsep + os.environ["PATH"],
                         "RUNNER_TEMP": str(output), "SCENARIO": scenario, "RETRY_STATUS": str(retry_status),
                         "RECOVER_AT": str(recover_at), "ONESA_DRONE_KOTLIN_RETRY_DELAYS": "0 0 0"},
                    capture_output=True, text=True, timeout=10,
                )
                self.assertEqual(result.returncode, expected_status, result.stdout + result.stderr)
                self.assertEqual((output / "attempts").read_text().splitlines(), attempts)
                calls = (output / "arguments").read_text().splitlines()
                for call in calls:
                    self.assertTrue(all(setting in call.split() for setting in network), call)
                    self.assertTrue(call.endswith("assembleDebug"), call)
                stacktraces = [call for call in calls if "--stacktrace" in call.split()]
                self.assertEqual(stacktraces, calls[3:] if len(calls) == 4 else [])
                # Only retries refresh Gradle's cached missing-module results,
                # each after printing the repositories' bare HTTP status codes.
                refreshed = [call for call in calls if "--refresh-dependencies" in call.split()]
                self.assertEqual(refreshed, calls[1:])
                probes = re.findall(r"^Kotlin plugin repository HTTP status: Maven Central marker (\d{3}), "
                                    r"implementation (\d{3}); Gradle Plugin Portal implementation (\d{3})\.$",
                                    result.stdout, re.MULTILINE)
                self.assertEqual(probes, [("000", "000", "000")] * (len(calls) - 1))

    def test_maven_central_mirror_is_scoped_to_central_and_off_by_default(self):
        wrapper = (native.ROOT / "scripts/mobile_release/android-gradle.sh").read_text()
        init = wrapper.split("<<'GRADLE'\n", 1)[1].split("\nGRADLE", 1)[0]
        guard = "if (System.getenv('ONESA_DRONE_MAVEN_CENTRAL_MIRROR') == '1') {"
        self.assertEqual(init.count(guard), 1)
        # The pinned Foojay repository is registered first, so it still answers first.
        self.assertLess(init.index("name = 'OnesaDronePinnedFoojay'"), init.index(guard))
        block = init.split(guard, 1)[1]
        self.assertIn("new URI('https://maven-central.storage-download.googleapis.com/maven2/')", block)
        self.assertIn("url.scheme == 'https' && url.host in ['repo.maven.apache.org', 'repo1.maven.org']", block)
        self.assertIn("url.path.replaceAll('/+$', '') == '/maven2'", block)
        self.assertIn("def plugins = settings.pluginManagement.repositories", block)
        for container in ("settings.buildscript.repositories", "plugins",
                          "settings.dependencyResolutionManagement.repositories",
                          "project.buildscript.repositories", "project.repositories"):
            self.assertIn(f"useMirror({container})", block)
        # The Plugin Portal redirects what it does not host to Maven Central, so the
        # mirror precedes it; the implicit portal stays only for settings without
        # plugin repositories of their own.
        self.assertRegex(block, r"plugins\.maven \{\s*name = 'OnesaDroneMavenCentralMirror'\s*url = mirror\s*\}\s*"
                                r"def portal = plugins\.gradlePluginPortal\(\)\s*"
                                r"plugins\.whenObjectAdded \{ repository ->\s*"
                                r"if \(!repository\.is\(portal\)\) \{\s*plugins\.remove\(portal\)\s*\}\s*\}")
        self.assertEqual(init.count("maven-central.storage-download.googleapis.com"), 1)

    def test_maven_central_refusal_switches_to_the_mirror(self):
        wrapper = native.ROOT / "scripts/mobile_release/android-gradle.sh"
        tools = self.root / "tools"
        tools.mkdir()
        fingerprints = re.findall(r"\b[0-9a-f]{64}\b", wrapper.read_text())
        (tools / "shasum").write_text("#!/bin/bash\n" + "\n".join(
            f'[[ "$3" == *{suffix} ]] && {{ echo {digest}; exit 0; }}' for suffix, digest in zip(
                ("convention.gradle.plugin-1.0.0.pom", "foojay-resolver-1.0.0.pom",
                 ".module", ".jar"), fingerprints)) + "\n")
        # Answers Maven Central with the status in central-status, everything else with 200.
        (tools / "curl").write_text("""#!/bin/bash
url=${@: -1}; out=; write=
while (($#)); do
  case "$1" in --output) out=$2; shift ;; --write-out) write=1; shift ;; esac
  shift
done
[[ -n "$out" ]] && touch "$out"
if [[ -n "$write" ]]; then
  if [[ "$url" == https://repo.maven.apache.org/* ]]; then cat "$RUNNER_TEMP/central-status"; else printf 200; fi
fi
""")
        (tools / "gradle").write_text("""#!/bin/bash
printf '%s\n' "${ONESA_DRONE_MAVEN_CENTRAL_MIRROR:-unset}" >> "$RUNNER_TEMP/mirror"
attempt=$(wc -l < "$RUNNER_TEMP/mirror")
if [[ -n "$REFUSE_AFTER" && "$attempt" -ge "$REFUSE_AFTER" ]]; then printf 429 > "$RUNNER_TEMP/central-status"; fi
if [[ "$ONESA_DRONE_MAVEN_CENTRAL_MIRROR" == 1 ]]; then exit 0; fi
case "$FAILURE" in
  plugin)
    echo "/node_modules/@react-native/gradle-plugin/build.gradle.kts"
    echo "could not resolve plugin artifact 'org.jetbrains.kotlin.jvm:org.jetbrains.kotlin.jvm.gradle.plugin:2.2.0'" ;;
  central)
    echo "> Could not GET 'https://repo.maven.apache.org/maven2/com/example/lib/1.0/lib-1.0.pom'. Received status code 429 from server: Too Many Requests" ;;
  compile) echo "Compilation failed" ;;
esac
exit 8
""")
        for tool in ("shasum", "curl", "gradle"):
            (tools / tool).chmod(0o755)
        for index, (initial, refuse_after, failure, preset, status, mirror, notices) in enumerate((
            # Central refuses before the first attempt: every attempt uses the mirror.
            ("429", "", "plugin", "", 0, ["1"], 1),
            ("503", "", "plugin", "", 0, ["1"], 1),
            # Central answers, or gives no answer at all: keep Central.
            ("200", "", "compile", "", 8, ["unset"], 0),
            ("000", "", "compile", "", 8, ["unset"], 0),
            # Central starts refusing during the first attempt: the retry uses the mirror.
            ("200", "1", "plugin", "", 0, ["unset", "1"], 1),
            # A Central refusal for any artifact is retried through the mirror.
            ("200", "1", "central", "", 0, ["unset", "1"], 1),
            # Gradle saw Central refuse even though a single probe still gets 200.
            ("200", "", "central", "", 0, ["unset", "1"], 1),
            # Central keeps answering 200, so retries stay on Central and fail.
            ("200", "", "plugin", "", 8, ["unset", "unset", "unset"], 0),
            # An operator preset uses the mirror without probing.
            ("200", "", "compile", "1", 0, ["1"], 0),
        )):
            with self.subTest(initial=initial, refuse_after=refuse_after, failure=failure, preset=preset):
                output = self.root / f"mirror-{index}"
                output.mkdir()
                (output / "central-status").write_text(initial)
                env = {**os.environ, "PATH": str(tools) + os.pathsep + os.environ["PATH"],
                       "RUNNER_TEMP": str(output), "FAILURE": failure, "REFUSE_AFTER": refuse_after,
                       "ONESA_DRONE_KOTLIN_RETRY_DELAYS": "0 0"}
                env.pop("ONESA_DRONE_MAVEN_CENTRAL_MIRROR", None)
                if preset:
                    env["ONESA_DRONE_MAVEN_CENTRAL_MIRROR"] = preset
                result = subprocess.run(["bash", wrapper, tools / "gradle", "assembleDebug"], env=env,
                                        capture_output=True, text=True, timeout=10)
                self.assertEqual(result.returncode, status, result.stdout + result.stderr)
                self.assertEqual((output / "mirror").read_text().splitlines(), mirror)
                self.assertEqual(result.stdout.count("Maven Central refused this runner"), notices)
                if notices:
                    self.assertRegex(result.stdout, r"Maven Central refused this runner \((HTTP (429|503)|Gradle "
                                                    r"received a refusal status)\); resolving Maven Central "
                                                    r"coordinates from Google's Maven Central mirror\.")

    def test_gradle_retry_delays_must_be_small_whole_seconds(self):
        wrapper = native.ROOT / "scripts/mobile_release/android-gradle.sh"
        tools = self.root / "tools"
        tools.mkdir()
        for name, body in (("curl", 'while [[ "$1" != --output ]]; do shift; done\ntouch "$2"'),
                           ("shasum", "exit 0"),
                           ("gradle", "echo /node_modules/@react-native/gradle-plugin/build.gradle.kts\n"
                                      "echo \"could not resolve plugin artifact "
                                      "'org.jetbrains.kotlin.jvm:org.jetbrains.kotlin.jvm.gradle.plugin:2.2.0'\"\n"
                                      "exit 8")):
            (tools / name).write_text("#!/bin/bash\n" + body + "\n")
            (tools / name).chmod(0o755)
        fingerprints = re.findall(r"\b[0-9a-f]{64}\b", wrapper.read_text())
        (tools / "shasum").write_text("#!/bin/bash\n" + "\n".join(
            f'[[ "$3" == *{suffix} ]] && {{ echo {digest}; exit 0; }}' for suffix, digest in zip(
                ("convention.gradle.plugin-1.0.0.pom", "foojay-resolver-1.0.0.pom",
                 ".module", ".jar"), fingerprints)) + "\n")
        for delays in ("1;touch /tmp/x", "-1", "1000", "a", "1 2 3 4 5 6"):
            with self.subTest(delays=delays):
                result = subprocess.run(
                    ["bash", wrapper, tools / "gradle", "assembleDebug"],
                    env={**os.environ, "PATH": str(tools) + os.pathsep + os.environ["PATH"],
                         "RUNNER_TEMP": str(self.root), "ONESA_DRONE_KOTLIN_RETRY_DELAYS": delays},
                    capture_output=True, text=True, timeout=10,
                )
                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertIn("Invalid Kotlin plugin retry delay", result.stderr)

    def android(self, *, machine=183, extra=None, native_compression=zipfile.ZIP_STORED, hermes=False):
        apk = self.root / "app-debug.apk"
        header = bytearray(64)
        header[:6] = b"\x7fELF\x02\x01"
        struct.pack_into("<H", header, 18, machine)
        with zipfile.ZipFile(apk, "w") as archive:
            archive.writestr("AndroidManifest.xml", b"synthetic compiled manifest")
            archive.writestr("classes.dex", b"dex\n035\x00synthetic")
            archive.writestr("lib/arm64-v8a/libreactnative.so", header, compress_type=native_compression)
            if hermes:
                archive.writestr("lib/arm64-v8a/libhermesvm.so", header, compress_type=native_compression)
            if extra:
                archive.writestr(extra, b"synthetic")
        return apk

    def ios(self, *, signing=None):
        app = self.root / "OnesaDrone.app"
        app.mkdir()
        info = {"CFBundleIdentifier": native.APP_ID, "CFBundleExecutable": native.APP_NAME,
                "CFBundleSupportedPlatforms": ["iPhoneSimulator"], "DTPlatformName": "iphonesimulator",
                "UIDeviceFamily": [1, 2]}
        (app / "Info.plist").write_bytes(plistlib.dumps(info))
        (app / native.APP_NAME).write_bytes(executable(signing=signing))
        (app / native.APP_NAME).chmod(0o755)
        return app

    def test_android_requires_debug_identity_and_actual_arm64_native_payload(self):
        badging = "package: name='eu.onesa.drone' versionCode='1'\napplication-debuggable\n"
        self.assertEqual(native.android_identity(self.android(), badging)["architecture"], "arm64-v8a")
        for invalid in (badging.replace("eu.onesa.drone", "eu.onesa.other"),
                        badging.replace("application-debuggable", "")):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                native.android_identity(self.android(), invalid)
        for kwargs in ({"machine": 62}, {"extra": "../outside"}, {"extra": "lib/x86_64/other.so"}):
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                native.android_identity(self.android(**kwargs), badging)

    def test_apk_symlink_member_is_refused(self):
        badging = "package: name='eu.onesa.drone' versionCode='1'\napplication-debuggable\n"
        apk = self.android()
        with zipfile.ZipFile(apk, "a") as archive:
            item = zipfile.ZipInfo("secret-link")
            item.external_attr = (stat.S_IFLNK | 0o777) << 16
            archive.writestr(item, "/outside")
        with self.assertRaises(ValueError):
            native.android_identity(apk, badging)

    def test_simulator_requires_arm64_ios_simulator_mach_o(self):
        self.assertEqual(native.simulator_executable(executable()), "none")
        for data in (executable(platform=2), executable(cpu=0x01000007), b"not a native binary",
                     executable()[:-1]):
            with self.subTest(data=data), self.assertRaises(ValueError):
                native.simulator_executable(data)

    def test_linker_adhoc_is_distinguished_from_distribution_signing(self):
        self.assertEqual(native.simulator_executable(executable(signing="ad-hoc")), "ad-hoc")
        with self.assertRaises(ValueError):
            native.simulator_executable(executable(signing="distribution"))
        signature = bytearray(executable(signing="ad-hoc"))
        struct.pack_into(">I", signature, 84, 0x10000)  # A CMS signer slot is never accepted.
        with self.assertRaises(ValueError):
            native.simulator_executable(bytes(signature))

    def test_adhoc_payload_also_requires_apple_signature_verification(self):
        app = self.ios(signing="ad-hoc")
        with patch.object(native, "verify_adhoc") as verify:
            identity, _files = native.ios_identity(app)
        verify.assert_called_once_with(app / native.APP_NAME)
        self.assertEqual(identity["code_signature"], "ad-hoc")
        self.assertEqual(identity["code_signature_scope"], "main-executable")
        self.assertEqual(identity["code_signature_verification"], "apple-strict-standalone-copy")
        self.assertEqual(identity["bundle_resource_seal"], "absent")
        self.assertIs(identity["distribution_signed"], False)
        with patch.object(native, "verify_adhoc", side_effect=ValueError("bad code hashes")):
            with self.assertRaises(ValueError):
                native.ios_identity(app)

    def test_apple_signature_rejection_preserves_bounded_diagnostics_and_refusal(self):
        path = self.root / "OnesaDrone.app/OnesaDrone"
        for stderr, output, expected in (
            ("synthetic validation rejection\n", "", "synthetic validation rejection"),
            ("", "synthetic stdout\x00detail", "synthetic stdout?detail"),
            ("\x1b[31mrejection\r\n\twith details\n", "", "?[31mrejection with details"),
            (None, None, "no diagnostic output"),
            ("x" * 10000, "", "[truncated]"),
            ("x" * (64 * 1024 + 1), "", "Unexpected code-signature verification output"),
        ):
            error = subprocess.CalledProcessError(1, ["codesign", "--verify", "--strict", str(path)],
                                                 output=output, stderr=stderr)
            with self.subTest(expected=expected), patch.object(native, "command", side_effect=error) as command, \
                    patch.object(native.subprocess, "run") as display, self.assertRaises(ValueError) as caught:
                native._verify_adhoc_file(path)
            command.assert_called_once_with("codesign", "--verify", "--strict", str(path))
            display.assert_not_called()
            self.assertIn(expected, str(caught.exception))
            self.assertLessEqual(len(str(caught.exception)), 8300)

    def test_strict_signature_check_uses_owned_exact_copy_and_cleans_it(self):
        original = self.ios(signing="ad-hoc") / native.APP_NAME
        before = original.read_bytes()
        copies = []

        def verify(*args):
            self.assertEqual(args[:3], ("codesign", "--verify", "--strict"))
            copy = Path(args[3])
            copies.append(copy)
            self.assertEqual(copy.read_bytes(), before)
            self.assertFalse(copy.is_relative_to(original.parent))
            self.assertEqual(stat.S_IMODE(copy.parent.stat().st_mode), 0o700)
            self.assertEqual(copy.parent.stat().st_uid, native.os.getuid())
            self.assertEqual(stat.S_IMODE(copy.stat().st_mode), 0o600)
            return ""

        with patch.object(native, "command", side_effect=verify), \
                patch.object(native.subprocess, "run", return_value=SimpleNamespace(
                    stdout="", stderr="Signature=adhoc\nTeamIdentifier=not set\n")) as display:
            native.verify_adhoc(original)
        self.assertEqual(len(copies), 1)
        display.assert_called_once_with(["codesign", "--display", "--verbose=4", str(copies[0])],
                                        check=True, capture_output=True, text=True, timeout=30)
        self.assertFalse(copies[0].parent.exists())
        self.assertEqual(original.read_bytes(), before)

    def test_signature_copy_refuses_mutation_tool_failure_or_signing_identity(self):
        original = self.ios(signing="ad-hoc") / native.APP_NAME
        before = original.read_bytes()
        for failure in ("original", "copy", "verify", "display", "identity", "original-after-display", "copy-after-display"):
            original.write_bytes(before)
            copies = []

            def verify(*args):
                copy = Path(args[3])
                copies.append(copy)
                if failure in {"original", "copy"}:
                    (original if failure == "original" else copy).write_bytes(b"changed")
                if failure == "verify":
                    raise subprocess.CalledProcessError(1, args, stderr="synthetic code-hash refusal")
                return ""

            def display(*args, **kwargs):
                if failure == "display":
                    raise subprocess.CalledProcessError(1, args[0], stderr="synthetic display refusal")
                if failure.endswith("-after-display"):
                    (original if failure.startswith("original") else copies[0]).write_bytes(b"changed")
                return SimpleNamespace(stdout="", stderr="Signature=adhoc\nTeamIdentifier="
                                       + ("unexpected" if failure == "identity" else "not set") + "\n")

            with self.subTest(failure=failure), patch.object(native, "command", side_effect=verify), \
                    patch.object(native.subprocess, "run", side_effect=display), \
                    self.assertRaises((ValueError, subprocess.CalledProcessError)):
                native.verify_adhoc(original)
            self.assertEqual(len(copies), 1)
            self.assertFalse(copies[0].parent.exists())

    def test_signature_copy_creation_failure_cleans_the_owned_directory(self):
        original = self.ios(signing="ad-hoc") / native.APP_NAME
        before = original.read_bytes()
        copies = []
        original_open = native.os.open

        def fail_copy(path, *args, **kwargs):
            if Path(path).name == native.APP_NAME:
                copies.append(Path(path))
                raise OSError("synthetic copy creation failure")
            return original_open(path, *args, **kwargs)

        with patch.object(native.os, "open", side_effect=fail_copy), \
                patch.object(native, "command") as command, self.assertRaises(OSError):
            native.verify_adhoc(original)
        command.assert_not_called()
        self.assertEqual(len(copies), 1)
        self.assertFalse(copies[0].parent.exists())
        self.assertEqual(original.read_bytes(), before)

    def test_signature_copy_rejects_unbounded_or_linked_input_and_bundle_temp_directory(self):
        original = self.ios(signing="ad-hoc") / native.APP_NAME
        link = self.root / "linked-executable"
        link.symlink_to(original)
        other_bundle = self.root / "Other.APP"
        other_bundle.mkdir()
        with patch.object(native, "command") as command:
            with self.assertRaises(ValueError):
                native.verify_adhoc(link)
            with patch.object(native, "FILE_LIMIT", 1), self.assertRaises(ValueError):
                native.verify_adhoc(original)
            for parent in (original.parent, other_bundle):
                with self.subTest(parent=parent), tempfile.TemporaryDirectory(dir=parent) as inside:
                    with patch.object(native.tempfile, "TemporaryDirectory") as temporary:
                        temporary.return_value.__enter__.return_value = inside
                        with self.assertRaisesRegex(ValueError, "outside bundles"):
                            native.verify_adhoc(original)
            command.assert_not_called()

    def test_ios_qualifies_source_bytes_and_detects_mutation(self):
        app = self.ios()
        (app / "empty-resource").write_bytes(b"")
        identity, files = native.ios_identity(app)
        self.assertEqual(identity["code_signature"], "none")
        self.assertEqual(files["empty-resource"]["size_bytes"], 0)
        self.assertTrue(files[native.APP_NAME]["executable"])
        (app / "resource").write_text("changed")
        self.assertNotEqual(native.ios_identity(app)[0]["bundle_tree_sha256"], identity["bundle_tree_sha256"])

    def test_ios_rejects_device_identity_and_signing_material(self):
        app = self.ios()
        info = plistlib.loads((app / "Info.plist").read_bytes())
        original = copy.deepcopy(info)
        for key, value in (("CFBundleIdentifier", "eu.onesa.other"), ("CFBundleSupportedPlatforms", ["iPhoneOS"]),
                           ("DTPlatformName", "iphoneos"), ("UIDeviceFamily", [1])):
            info = {**original, key: value}
            (app / "Info.plist").write_bytes(plistlib.dumps(info))
            with self.subTest(key=key), self.assertRaises(ValueError):
                native.ios_identity(app)
        (app / "Info.plist").write_bytes(plistlib.dumps(original))
        (app / "embedded.mobileprovision").write_text("synthetic")
        with self.assertRaises(ValueError):
            native.ios_identity(app)
        (app / "embedded.mobileprovision").unlink()
        (app / "signing.p12").write_text("synthetic")
        with self.assertRaises(ValueError):
            native.ios_identity(app)

    def test_ios_rejects_external_links_and_bundle_bounds(self):
        app = self.ios()
        (app / "outside").symlink_to(self.root / "outside")
        with self.assertRaises(ValueError):
            native.ios_identity(app)
        (app / "outside").unlink()
        with patch.object(native, "BUNDLE_LIMIT", 1), self.assertRaises(ValueError):
            native.ios_identity(app)

    def test_preserving_native_customizations_does_not_run_prebuild(self):
        mobile = self.root / native.MOBILE_PATH
        (mobile / "ios").mkdir(parents=True)
        custom = mobile / "ios/Local.swift"
        custom.write_text("existing local source")
        with patch.object(native, "locked_inputs", return_value={}), \
                patch.object(native, "source_binding", return_value={"source_commit": "a" * 40}), \
                patch.object(native.subprocess, "run") as run, self.assertRaises(ValueError):
            native.prepare("ios", self.root / "output", self.root)
        run.assert_not_called()
        self.assertEqual(custom.read_text(), "existing local source")

    def test_source_advance_or_other_tracked_change_invalidates_proof(self):
        source = {"source_commit": "a" * 40, "source_path": "onesa-drone"}
        placeholder = "onesa-drone/frontend/drone/mobile/ios/README.md"
        with patch.object(native, "command", side_effect=["a" * 40, placeholder, ""]):
            native.source_unchanged(self.root, source, "ios")
        for responses in (["b" * 40], ["a" * 40, placeholder + "\nonesa-drone/frontend/drone/mobile/App.js"],
                          ["a" * 40, placeholder, "frontend/drone/mobile/injected.js"]):
            with self.subTest(responses=responses), patch.object(native, "command", side_effect=responses), \
                    self.assertRaises(ValueError):
                native.source_unchanged(self.root, source, "ios")

    def test_large_generated_trees_preserve_exact_untracked_source_boundary(self):
        for prefix in ("", "onesa-drone"):
            for platform in ("ios", "android"):
                with self.subTest(prefix=prefix, platform=platform):
                    checkout = self.root / (prefix or "standalone") / platform
                    root = checkout / prefix if prefix else checkout
                    mobile = root / native.MOBILE_PATH
                    placeholder = mobile / platform / "README.md"
                    placeholder.parent.mkdir(parents=True)
                    placeholder.write_text("tracked native placeholder")
                    tracked = mobile / "App.js"
                    tracked.write_text("tracked application source")

                    def git(*args):
                        return subprocess.check_output(["git", "-C", str(checkout), *args], text=True).strip()

                    git("init", "--quiet")
                    git("add", ".")
                    git("-c", "user.name=Synthetic source fixture", "-c", "user.email=fixture@example.invalid",
                        "commit", "--quiet", "-m", "Synthetic native source")
                    source = {"source_commit": git("rev-parse", "HEAD"), "source_path": prefix or "."}
                    placeholder.unlink()
                    generated = placeholder.parent / "GeneratedHeaders"
                    generated.mkdir()
                    for index in range(512):
                        (generated / (f"Generated{index:04d}" + "a" * 100 + ".h")).write_text("synthetic")
                    build = mobile / ".validation/build"
                    build.mkdir(parents=True)
                    (build / "output").write_text("synthetic")
                    with self.assertRaisesRegex(ValueError, "Unexpected toolchain output"):
                        native.command("git", "-C", str(root), "ls-files", "--others", "--exclude-standard",
                                       "--", ".")
                    native.source_unchanged(root, source, platform)
                    other = "android" if platform == "ios" else "ios"
                    for name in ("injected.js", platform + "-spoof/Injected.h", ".validation-spoof/Injected.txt",
                                 other + "/Injected.txt", " space.js", "\n"):
                        path = mobile / name
                        path.parent.mkdir(parents=True, exist_ok=True)
                        path.write_text("unexpected application source")
                        with self.subTest(name=name), self.assertRaisesRegex(ValueError, "Untracked application"):
                            native.source_unchanged(root, source, platform)
                        path.unlink()
                    tracked.write_text("changed tracked source")
                    with self.assertRaisesRegex(ValueError, "Tracked source changed"):
                        native.source_unchanged(root, source, platform)

    def prepared(self, platform):
        output = self.root / "evidence"
        output.mkdir()
        source = {"repository": "DruHustle/onesa-ug", "source_path": "onesa-drone",
                  "source_commit": "a" * 40, "source_tree": "b" * 40, "product_source_tree": "c" * 40}
        (output / "prepared.json").write_text(json.dumps({"platform": platform, "source": source, "inputs": {}}))
        return output

    def test_android_proof_binds_exact_retained_bytes_without_release_authority(self):
        output = self.prepared("android")
        apk = self.root / native.MOBILE_PATH / "android/app/build/outputs/apk/debug/app-debug.apk"
        apk.parent.mkdir(parents=True)
        apk.write_bytes(self.android().read_bytes())
        badging = "package: name='eu.onesa.drone' versionCode='1'\napplication-debuggable\n"
        with patch.object(native, "locked_inputs", return_value={}), \
                patch.object(native, "source_unchanged"), \
                patch.object(native, "command", side_effect=["v24.22.1", badging]), \
                patch.object(native.os, "environ", {"ANDROID_HOME": "/synthetic-sdk"}), \
                patch.object(native.subprocess, "run", return_value=SimpleNamespace(
                    stderr='openjdk version "17.0.1"', stdout="")):
            native.qualify("android", output, self.root)
        proof = json.loads((output / "compile-proof.json").read_text())
        retained = output / proof["output"]["name"]
        self.assertEqual(retained.read_bytes(), apk.read_bytes())
        self.assertEqual(proof["output"]["sha256"], hashlib.sha256(apk.read_bytes()).hexdigest())
        self.assertEqual(proof["source_commit"], "a" * 40)
        self.assertIs(proof["verification_only"], True)
        self.assertIs(proof["release_authorized"], False)
        self.assertIs(proof["hardware_flight_enabled"], False)
        self.assertEqual(proof["qualification"], "native-compilation-only")

    def test_qualified_bench_artifact_has_distinct_identity_bundle_and_test_signature(self):
        output = self.prepared("android")
        prepared = output / "prepared.json"
        prepared.write_text(json.dumps({**json.loads(prepared.read_text()), "variant": "bench"}))
        apk = self.root / native.MOBILE_PATH / "android/app/build/outputs/apk/release/app-release.apk"
        apk.parent.mkdir(parents=True)
        apk.write_bytes(self.android(native_compression=zipfile.ZIP_DEFLATED, hermes=True).read_bytes())
        badging = ("package: name='eu.onesa.drone.bench' versionCode='1'\n"
                   "application-label:'Onesa Drone Bench'\n"
                   "launchable-activity: name='eu.onesa.drone.MainActivity' label='' icon=''\n")
        signer = ("Verified using v2 scheme (APK Signature Scheme v2): true\nNumber of signers: 1\n"
                  f"Signer #1 certificate SHA-256 digest: {native.BENCH_CERT_SHA256}")
        manifest = "    E: application (line=51)\n      A: android:extractNativeLibs(0x010104ea)=(type 0x12)0xffffffff"
        manifest += '\n    A: android:scheme(0x01010027)="onesadrone-bench"'
        with self.assertRaisesRegex(ValueError, "Hermes bundle missing"):
            native.android_identity(apk, badging, bench=True)
        payload = bytearray(256)
        payload[:8] = native.HERMES_MAGIC
        struct.pack_into("<I", payload, 8, native.HERMES_VERSION)
        struct.pack_into("<I", payload, 32, len(payload) + 20)
        bundle = bytes(payload) + hashlib.sha1(payload).digest()
        with zipfile.ZipFile(apk, "a") as archive:
            archive.writestr("assets/index.android.bundle", bundle)
        for bad in (badging.replace(".bench'", "'"), badging + "application-debuggable\n",
                    badging.replace(" Drone Bench", " Drone"), badging.replace(".MainActivity", ".OtherActivity")):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                native.android_identity(apk, bad, bench=True)
        for bad in (signer.replace(native.BENCH_CERT_SHA256, "f" * 64), signer.replace(": true", ": false"),
                    signer.replace("signers: 1", "signers: 2"), signer + "\nSigner #2 certificate SHA-256 digest: ab"):
            with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, "test signing"):
                native.bench_signer(bad)
        with self.assertRaisesRegex(ValueError, "variant"):
            native.qualify("android", output, self.root)
        with patch.object(native, "locked_inputs", return_value={}), patch.object(native, "source_unchanged"), \
                patch.object(native, "command", side_effect=["v24.22.1", badging, manifest, signer]) as invoked, \
                patch.object(native.os, "environ", {"ANDROID_HOME": "/synthetic-sdk"}), \
                patch.object(native.subprocess, "run", return_value=SimpleNamespace(
                    stderr='openjdk version "17.0.1"', stdout="")):
            native.qualify("android", output, self.root, bench=True)
        invoked.assert_any_call("/synthetic-sdk/build-tools/37.0.0/apksigner", "verify",
                                "--verbose", "--print-certs", str(apk))
        proof = json.loads((output / "compile-proof.json").read_text())
        self.assertEqual(proof["target"], "android-arm64-bench")
        self.assertEqual(proof["qualification"], "offline-bench-package")
        self.assertEqual(proof["identity"]["native_library_packaging"], "compressed-for-install-time-extraction")
        self.assertEqual(proof["identity"]["native_library_extraction"], "explicit")
        self.assertFalse(proof["device_launch_verified"])
        self.assertFalse(proof["release_authorized"])
        self.assertFalse(proof["hardware_flight_enabled"])
        self.assertFalse(proof["identity"]["distribution_signed"])
        self.assertEqual(proof["identity"]["configuration"], "release")
        self.assertEqual(proof["identity"]["embedded_bundle"]["sha256"], hashlib.sha256(bundle).hexdigest())
        self.assertEqual(proof["identity"]["signer_certificate_sha256"], native.BENCH_CERT_SHA256)
        self.assertEqual(proof["output"]["name"], "OnesaDrone-arm64-bench.apk")
        self.assertEqual(proof["output"]["sha256"], hashlib.sha256(apk.read_bytes()).hexdigest())
        self.assertEqual((output / proof["output"]["name"]).read_bytes(), apk.read_bytes())

    def test_bench_rejects_direct_apk_loading_on_translated_android(self):
        application = "    E: application (line=51)"
        attribute = "      A: android:extractNativeLibs(0x010104ea)=(type 0x12)"
        self.assertEqual(native.bench_native_library_extraction(application), "platform-default")
        for false_setting in (attribute + "0x0", attribute + "invalid"):
            with self.assertRaisesRegex(ValueError, "permit native-library extraction"):
                native.bench_native_library_extraction(application + "\n" + false_setting)
        with self.assertRaisesRegex(ValueError, "manifest missing"):
            native.bench_native_library_extraction("")
        badging = ("package: name='eu.onesa.drone.bench' versionCode='1'\n"
                   "application-label:'Onesa Drone Bench'\n"
                   "launchable-activity: name='eu.onesa.drone.MainActivity' label='' icon=''")
        # The prior APK had correct ARM64 binaries and Hermes bytecode but stored
        # its shared libraries uncompressed. Mixed compression also fails the check.
        with patch.object(native, "embedded_hermes", return_value={}):
            with self.assertRaisesRegex(ValueError, "compressed for install-time"):
                native.android_identity(self.android(hermes=True), badging, bench=True)
            with self.assertRaisesRegex(ValueError, "Hermes native runtime missing"):
                native.android_identity(self.android(native_compression=zipfile.ZIP_DEFLATED), badging, bench=True)
            apk = self.android(native_compression=zipfile.ZIP_DEFLATED, hermes=True)
            with zipfile.ZipFile(apk, "a") as archive:
                archive.writestr("lib/arm64-v8a/libother.so", bytes(64))
            with self.assertRaisesRegex(ValueError, "compressed for install-time"):
                native.android_identity(apk, badging, bench=True)

    def test_bench_signer_accepts_actual_sdk_37_certificate_labels_and_rejects_other_certs(self):
        # SDK 37 verification of the retained Expo APK (v2) and the same fixture
        # signed using the template test certificate with v3 enabled.
        pin = native.BENCH_CERT_SHA256
        modern = "Verified using v2 scheme (APK Signature Scheme v2): true\n"
        count = "Number of signers: 1\n"
        field = " certificate SHA-256 digest: "
        v2 = "V2 Signer:" + field + pin
        v3 = "V3.0 Signer:" + field + pin
        low = "Signer (minSdkVersion=28, maxSdkVersion=32)" + field + pin
        high = "Signer (minSdkVersion=33, maxSdkVersion=2147483647)" + field + pin
        for certs in (v2, v3, low + "\n" + high):
            self.assertEqual(native.bench_signer(modern + count + certs)["signer_certificate_sha256"], pin)
        for certs in (v2 + "\n" + v3.replace(pin, "f" * 64), high.replace(pin, ""),
                      v2.replace("certificate", "public key"), v2.replace("V2 Signer:", "Signer #2")):
            with self.subTest(certs=certs), self.assertRaisesRegex(ValueError, "certificate entries"):
                native.bench_signer(modern + count + certs)
        with self.assertRaisesRegex(ValueError, "verified schemes: none"):
            native.bench_signer(modern.replace(": true", ": false") + count + v2)

    def test_bench_rejects_plain_javascript_and_invalid_hermes_files(self):
        apk = self.root / "bench.apk"
        hbc = bytearray(256)
        hbc[:8] = native.HERMES_MAGIC
        struct.pack_into("<I", hbc, 8, native.HERMES_VERSION)
        struct.pack_into("<I", hbc, 32, len(hbc) + 20)
        for payload in [b"console.log('test')", b"x" * 256, bytes(hbc) + b"x" * 20,
                        bytes(hbc) + hashlib.sha1(hbc).digest() + b"trailing"]:
            with zipfile.ZipFile(apk, "w") as archive:
                archive.writestr("assets/index.android.bundle", payload)
            with zipfile.ZipFile(apk) as archive, self.assertRaisesRegex(ValueError, "Hermes"):
                native.embedded_hermes(archive)
        with self.assertRaisesRegex(ValueError, "require Android"):
            native.prepare("ios", self.root / "output", self.root, bench=True)

    def test_bench_build_uses_distinct_package_callback_and_offline_entry(self):
        gradle = self.root / "app/build.gradle"
        strings = self.root / "app/src/main/res/values/strings.xml"
        manifest = self.root / "app/src/main/AndroidManifest.xml"
        strings.parent.mkdir(parents=True)
        gradle.write_text("namespace 'eu.onesa.drone'\napplicationId 'eu.onesa.drone'\n" + native.EXPO_ENTRY)
        strings.write_text('<resources><string name="app_name">Onesa Drone</string></resources>')
        manifest.write_text('<data android:scheme="onesadrone"/>')
        native.configure_bench(self.root)
        self.assertIn("namespace 'eu.onesa.drone'", gradle.read_text())
        self.assertIn("applicationId 'eu.onesa.drone.bench'", gradle.read_text())
        self.assertIn('entryFile = new File(projectRoot, "bench-entry.jsx")', gradle.read_text())
        self.assertIn('Onesa Drone Bench</string>', strings.read_text())
        self.assertEqual(manifest.read_text(), '<data android:scheme="onesadrone-bench"/>')
        with self.assertRaisesRegex(ValueError, "configuration differs"):
            native.configure_bench(self.root)

    def test_ios_proof_retains_only_simulator_app_and_actual_resolver_locks(self):
        output = self.prepared("ios")
        app = self.ios()
        destination = self.root / native.MOBILE_PATH / ".validation/ios-build/Build/Products/Debug-iphonesimulator"
        destination.mkdir(parents=True)
        app.rename(destination / app.name)
        ios = self.root / native.MOBILE_PATH / "ios"
        ios.mkdir()
        (ios / "Podfile.lock").write_text("PODS:\n  - Synthetic (1.0)\nSPEC CHECKSUMS:\n  Synthetic: fixture\n")
        swift = ios / "OnesaDrone.xcworkspace/xcshareddata/swiftpm/Package.resolved"
        swift.parent.mkdir(parents=True)
        swift.write_text('{"pins": [], "version": 3}')
        with patch.object(native, "locked_inputs", return_value={}), \
                patch.object(native, "source_unchanged"), \
                patch.object(native, "command", side_effect=["v24.22.1", "Xcode fixture", "1.16.2", "26.0"]):
            native.qualify("ios", output, self.root)
        proof = json.loads((output / "compile-proof.json").read_text())
        self.assertEqual(proof["identity"]["code_signature"], "none")
        self.assertEqual(proof["toolchain"]["resolver_lock_status"], "first-resolution-observed")
        self.assertEqual((output / "Podfile.lock").read_bytes(), (ios / "Podfile.lock").read_bytes())
        self.assertEqual((output / "swiftpm-01-Package.resolved").read_bytes(), swift.read_bytes())
        artifact = output / proof["output"]["name"]
        self.assertEqual(proof["output"]["sha256"], hashlib.sha256(artifact.read_bytes()).hexdigest())
        with native.tarfile.open(artifact) as archive:
            self.assertEqual(set(archive.getnames()), {"OnesaDrone.app/Info.plist", "OnesaDrone.app/OnesaDrone"})


class NativeInputTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.mobile = Path(self.temp.name)
        dependencies = {"expo": native.EXPO_VERSION, "react-native": native.REACT_NATIVE_VERSION}
        self.package = {"dependencies": dependencies}
        self.lock = {"lockfileVersion": 3, "packages": {"": {"dependencies": dependencies}}}
        for name, version in dependencies.items():
            path = self.mobile / "node_modules" / name
            path.mkdir(parents=True)
            (path / "package.json").write_text(json.dumps({"version": version}))
            self.lock["packages"]["node_modules/" + name] = {"version": version}
        self.config = {"expo": {"name": "Onesa Drone", "ios": {"bundleIdentifier": native.APP_ID,
                       "supportsTablet": True}, "android": {"package": native.APP_ID},
                       "userInterfaceStyle": "automatic", "updates": {"enabled": False},
                       "extra": {"simulationOnly": True, "hardwareFlightEnabled": False}}}
        (self.mobile / "node_modules/expo/template.tgz").write_bytes(b"synthetic template")
        versions = self.mobile / "node_modules/react-native/gradle/libs.versions.toml"
        versions.parent.mkdir()
        versions.write_text("[versions]\n" + "\n".join(f'{key} = "{value}"'
                                                     for key, value in native.ANDROID_VERSIONS.items()))
        self.write()
        self.pin = patch.object(native, "TEMPLATE_SHA256", hashlib.sha256(b"synthetic template").hexdigest())
        self.pin.start()
        self.addCleanup(self.pin.stop)

    def write(self):
        for name, value in (("package.json", self.package), ("package-lock.json", self.lock),
                            ("app.json", self.config)):
            (self.mobile / name).write_text(json.dumps(value))

    def test_reviewed_expo_version_matches_the_mobile_application(self):
        manifest = json.loads((native.ROOT / native.MOBILE_PATH / "package.json").read_text())
        self.assertEqual(manifest["dependencies"]["expo"], native.EXPO_VERSION)
        self.assertEqual(manifest["dependencies"]["react-native"], native.REACT_NATIVE_VERSION)

    def test_installed_locked_sdk_and_local_template_are_bound(self):
        value = native.locked_inputs(self.mobile)
        self.assertEqual(set(value["files_sha256"]), {"package.json", "package-lock.json", "app.json"})
        (self.mobile / "node_modules/expo/template.tgz").write_bytes(b"changed template")
        with self.assertRaises(ValueError):
            native.locked_inputs(self.mobile)

    def test_configuration_or_dependency_drift_is_refused(self):
        for mutate in (
            lambda: self.config["expo"]["extra"].update(hardwareFlightEnabled=True),
            lambda: self.package["dependencies"].update(expo=f"~{native.EXPO_VERSION}"),
        ):
            with self.subTest(mutate=mutate):
                package, config = copy.deepcopy(self.package), copy.deepcopy(self.config)
                mutate()
                self.write()
                with self.assertRaises(ValueError):
                    native.locked_inputs(self.mobile)
                self.package, self.config = package, config
                self.write()
        (self.mobile / "node_modules/expo/package.json").write_text('{"version":"0.0.0"}')
        with self.assertRaises(ValueError):
            native.locked_inputs(self.mobile)


if __name__ == "__main__":
    unittest.main()


class HardwareHandoffTests(unittest.TestCase):
    def test_unqualified_manufacturer_app_handoff_is_not_exposed(self):
        app = (Path(__file__).resolve().parents[1] / "frontend/drone/mobile/App.jsx").read_text(
            encoding="utf-8"
        )
        self.assertIn("HARDWARE_HANDOFF_REASON", app)
        self.assertNotIn("vendorApp", app)
        self.assertNotIn("View CHUBORY FLY", app)
        self.assertNotIn("while flying", app)
        root = Path(__file__).resolve().parents[1]
        readme = (root / "frontend/drone/mobile/README.md").read_text(encoding="utf-8")
        self.assertIn("no manufacturer-app handoff", readme)
        self.assertNotIn("offering an external handoff", readme)
        assessment = (root / "docs/engineering/chubory-a77-prototype.md").read_text(
            encoding="utf-8"
        )
        self.assertIn("not a supported Onesa integration", assessment)
        self.assertNotIn("explicit vendor-app video handoff", assessment)
