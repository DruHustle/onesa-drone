#!/usr/bin/env bash
set -euo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
mobile="$repo/frontend/drone/mobile"
case "${1:-}" in
  prepare)
    # Resolve xcodeproj through the same Ruby/gems CocoaPods uses on this Mac.
    cd "$mobile"
    hook='require File.expand_path("../../../../scripts/ios-simulator-ui/target", __dir__)'
    if ! grep -Fxq "$hook" ios/Podfile; then printf '\n%s\n' "$hook" >> ios/Podfile; fi
    "$repo/scripts/ios-simulator-ui/install-pods.sh"
    exit 0
    ;;
  test) mode=planner ;;
  auth) mode=auth
    : "${FIXTURE_CA:?Run the paired acceptance harness}" "${ONESA_FIXTURE_PASSWORD:?}" "${ONESA_FIXTURE_FACTOR:?}" "${ONESA_FIXTURE_CONTROL:?}"
    [[ "$EXPO_PUBLIC_DRONE_DEV_ORIGIN" == "https://127.0.0.1:54844" ]]
    ;;
  *) echo "Usage: $0 prepare|test|auth" >&2; exit 2 ;;
esac
cd "$mobile"
work=$(mktemp -d)
if [[ "$mode" == auth ]]; then
  # Xcode may record text entries/callbacks even with screenshots disabled. Only the summary leaves this directory.
  results="$work/account.xcresult"
else
  results=${IOS_UI_RESULTS:-"$mobile/.validation/simulator-ui.xcresult"}
fi
if [[ -e "$results" ]]; then echo "Choose a new IOS_UI_RESULTS path." >&2; exit 1; fi
mkdir -p "$(dirname "$results")"
device=''
metro=''
sampler=''
cleanup() {
  if [[ -n "$sampler" ]]; then
    kill "$sampler" 2>/dev/null || true; wait "$sampler" 2>/dev/null || true
    python3 "$repo/scripts/ios-simulator-ui/resources.py" summary "$work/resources.jsonl" || true
  fi
  if [[ -n "$metro" ]]; then kill "$metro" 2>/dev/null || true; wait "$metro" 2>/dev/null || true; fi
  if [[ -n "$device" ]]; then xcrun simctl shutdown "$device" 2>/dev/null || true; xcrun simctl delete "$device" || true; fi
  rm -rf "$work"
}
trap cleanup EXIT
# Choose an installed iPhone/runtime pairing, then create an entirely fresh
# simulator so the first-launch Keychain and subsequent persistence are observable.
xcrun simctl list devices available -j > "$work/devices.json"
xcrun simctl list runtimes -j > "$work/runtimes.json"
read -r runtime model < <(python3 "$repo/scripts/ios-simulator-ui/select_simulator.py" "$work/devices.json" "$work/runtimes.json")
# Hosted runners have 3 CPUs and 7 GB. Record load and memory pressure per phase;
# only bounded numbers are published when this script exits.
echo setup > "$work/phase"
python3 "$repo/scripts/ios-simulator-ui/resources.py" sample "$work/phase" "$work/resources.jsonl" &
sampler=$!
phase() {
  printf 'ONESA_IOS_UI_PHASE {"phase": "%s", "seconds": %d}\n' "$1" "$((SECONDS - phase_started))"
}
echo boot > "$work/phase"
booted=false
for attempt in 1 2; do
  device=$(xcrun simctl create "Onesa Drone UI $$ $attempt" "$model" "$runtime")
  if python3 "$repo/scripts/ios-simulator-ui/boot.py" "$device"; then booted=true; break; fi
  # A terminal migration failure can exit zero. Discard only this disposable
  # device; retry setup once, before certificates, apps or tests are installed.
  xcrun simctl shutdown "$device" >/dev/null 2>&1 || true
  xcrun simctl delete "$device"
  device=''
done
if [[ "$booted" != true ]]; then echo "Fresh simulator boot did not complete." >&2; exit 1; fi
if [[ "$mode" == auth ]]; then
  xcrun simctl keychain "$device" add-root-cert "$FIXTURE_CA"
fi
# Boot on the otherwise idle runner (booting after a native compile timed out
# twice on 24 Nov), then compile the app and UI test runner while the new
# simulator finishes its first-boot work. Metro and the test start afterwards,
# and `test-without-building` installs these exact products.
echo build > "$work/phase"
phase_started=$SECONDS
build_arguments=(build-for-testing -workspace ios/OnesaDrone.xcworkspace -scheme OnesaDroneSimulatorUI
  -configuration Debug -destination "platform=iOS Simulator,id=$device" -derivedDataPath .validation/ios-build
  ARCHS=arm64 ONLY_ACTIVE_ARCH=YES ENABLE_DEBUG_DYLIB=NO COMPILER_INDEX_STORE_ENABLE=NO)
if [[ "$mode" == auth ]]; then
  if ! RCT_NO_LAUNCH_PACKAGER=1 xcodebuild "${build_arguments[@]}" > "$work/private-xcode-build.log" 2>&1; then
    phase build
    python3 "$repo/scripts/ios_account_diagnostics.py" "$work/private-xcode-build.log"
    echo "Installed iOS UI test build did not pass." >&2
    exit 1
  fi
else
  RCT_NO_LAUNCH_PACKAGER=1 xcodebuild "${build_arguments[@]}"
fi
phase build
echo metro > "$work/phase"
if curl --noproxy '*' --silent --max-time 2 http://127.0.0.1:8081/status >/dev/null; then
  echo "Port 8081 already has a server. Stop it before running this checkout's Metro." >&2
  exit 1
fi
CI=1 EXPO_NO_TELEMETRY=1 EXPO_OFFLINE=1 node node_modules/expo/bin/cli start --localhost --port 8081 > "$work/metro.log" 2>&1 &
metro=$!
ready=false
for _ in {1..90}; do
  if ! kill -0 "$metro" 2>/dev/null; then cat "$work/metro.log" >&2; exit 1; fi
  if curl --noproxy '*' -fsS --max-time 2 http://127.0.0.1:8081/status 2>/dev/null | grep -Fq 'packager-status:running'; then ready=true; break; fi
  sleep 1
done
if [[ "$ready" != true ]]; then echo "Metro did not start." >&2; exit 1; fi
# Metro's status endpoint does not mean its first full bundle has compiled.
# Prepare that response before either Debug UI test starts its unchanged wait.
profile=planner
if [[ "$mode" == auth ]]; then profile=account; fi
python3 "$repo/scripts/verify_native_metro.py" "$work/metro-preflight.json" --profile "$profile"
# Start the timed UI test only once the new simulator's first-boot work has died
# down (under one core on average over 15 seconds), or after eight minutes at most.
# This never fails the run by itself.
echo settle > "$work/phase"
phase_started=$SECONDS
python3 "$repo/scripts/ios-simulator-ui/resources.py" settle "$device"
phase settle
if [[ "$mode" == auth ]]; then
  selected=AccountTests/testPortalSignInAndSystemCallback
  # Carry only the public, freshly generated CA into the XCTest process.
  fixture_ca_der=$(openssl x509 -in "$FIXTURE_CA" -outform DER | base64 | tr -d '\r\n')
  if [[ -z "$fixture_ca_der" ]]; then echo "Missing public fixture CA." >&2; exit 1; fi
  export TEST_RUNNER_ONESA_FIXTURE_CA_DER="$fixture_ca_der"
  export TEST_RUNNER_ONESA_FIXTURE_PASSWORD="$ONESA_FIXTURE_PASSWORD"
  export TEST_RUNNER_ONESA_FIXTURE_FACTOR="$ONESA_FIXTURE_FACTOR"
  export TEST_RUNNER_ONESA_FIXTURE_CONTROL="$ONESA_FIXTURE_CONTROL"
else
  selected=PlannerTests/testOfflineDraftSurvivesRelaunchAndHardwareStaysLocked
  if [[ -n "${IOS_UI_SCREENSHOTS:-}" ]]; then export TEST_RUNNER_ONESA_PLANNER_IMAGES=1; fi
fi
arguments=(test-without-building -workspace ios/OnesaDrone.xcworkspace -scheme OnesaDroneSimulatorUI
  -configuration Debug -destination "platform=iOS Simulator,id=$device" -parallel-testing-enabled NO
  -derivedDataPath .validation/ios-build -resultBundlePath "$results"
  "-only-testing:OnesaDroneSimulatorUI/$selected")
echo test > "$work/phase"
touch "$work/test-started"
phase_started=$SECONDS
if [[ "$mode" == auth ]]; then
  if ! RCT_NO_LAUNCH_PACKAGER=1 xcodebuild "${arguments[@]}" > "$work/private-xcode.log" 2>&1; then
    phase test
    python3 "$repo/scripts/ios_account_diagnostics.py" "$work/private-xcode.log"
    python3 "$repo/scripts/ios_crash_diagnostics.py" "$HOME/Library/Logs/DiagnosticReports" "$work/test-started" || true
    # Only allowlisted test checkpoint names can be published. Never echo account forms, URLs or Xcode's artifact.
    python3 - "$work/private-xcode.log" <<'PYCODE'
import sys
from pathlib import Path
text = Path(sys.argv[1]).read_text(errors="replace")
checkpoints = ["Portal email field", "Portal MFA challenge", "Native browser Done control",
               "Browser input is editable", "Browser keyboard is ready for input", "Named browser input received the fixture value",
               "Filled Portal form is ready to submit", "Current cold fixture flow is observable",
               "Issuer returned a credential count", "Issuer observed exactly one form submission",
               "Issuer count matches the current form",
               "Native keyboard dismissed before form action", "Explicit remembered browser session",
               "Scoped fixture product expiry", "Expired product session requires real sign-in",
               "Active Portal browser session", "Signed-out Drone planner", "Portal login in system browser",
               "Reused active Portal session without entering credentials", "OS callback returned the requested account",
               "Expected account authority", "Keychain session survives relaunch", "Revalidated account authority",
               "Confirmed central sign-out"]
failures = [line for line in text.splitlines() if "failed" in line and ("XCTAssert" in line or "XCTUnwrap" in line)]
for name in checkpoints:
    if any(name in line for line in failures):
        print("Failed installed iOS account checkpoint:", name)
PYCODE
    echo "Installed iOS sign-in did not pass." >&2
    exit 1
  fi
else
  if ! RCT_NO_LAUNCH_PACKAGER=1 xcodebuild "${arguments[@]}"; then
    phase test
    python3 "$repo/scripts/ios_crash_diagnostics.py" "$HOME/Library/Logs/DiagnosticReports" "$work/test-started" || true
    # Only this signed-out, synthetic planner test may export a failure image.
    if [[ -n "${IOS_UI_SCREENSHOTS:-}" ]]; then
      container=$(xcrun simctl get_app_container "$device" eu.onesa.drone.simulator-ui.xctrunner data 2>/dev/null || true)
      if [[ -n "$container" && -s "$container/Documents/planner-failure.png" ]]; then
        mkdir -p "$IOS_UI_SCREENSHOTS"
        cp "$container/Documents/planner-failure.png" "$IOS_UI_SCREENSHOTS/planner-failure.png"
      fi
    fi
    exit 1
  fi
fi
phase test
xcrun xcresulttool get test-results summary --path "$results" > "$work/summary.json"
receipt="$results.summary.json"
if [[ "$mode" == auth ]]; then receipt="$mobile/.validation/installed-account-summary.json"; fi
mkdir -p "$(dirname "$receipt")"
python3 - "$work/summary.json" "$receipt" "$runtime" "$model" "$(git rev-parse HEAD)" "$selected" <<'PY'
import json, sys
with open(sys.argv[1]) as result:
    summary = json.load(result)
if summary.get("passedTests") != 1 or summary.get("failedTests") != 0 or summary.get("skippedTests", 0):
    raise SystemExit("The required native UI test did not pass exactly once.")
receipt = {
    "source_commit": sys.argv[5], "runtime": sys.argv[3], "device_type": sys.argv[4],
    "test": sys.argv[6],
    "passed": 1, "failed": 0, "skipped": 0,
}
with open(sys.argv[2], "x") as output:
    json.dump(receipt, output, indent=2)
    output.write("\n")
print(json.dumps(receipt))
PY

if [[ "$mode" == planner && -n "${IOS_UI_SCREENSHOTS:-}" ]]; then
  container=$(xcrun simctl get_app_container "$device" eu.onesa.drone.simulator-ui.xctrunner data)
  mkdir -p "$IOS_UI_SCREENSHOTS"
  for filename in planner.png locked-video.png; do
    test -s "$container/Documents/$filename"
    cp "$container/Documents/$filename" "$IOS_UI_SCREENSHOTS/$filename"
  done
fi
