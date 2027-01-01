# Onesa Drone mobile field operations

iOS and Android React Native/Expo SDK 58 prototype. Production aircraft control is deliberately **disabled** by the Onesa Drone engineering policy.

## Portal account and private field records

Without an account, **Look around first** on the first screen opens the web demo at `https://drone.onesa.eu/demo` in the browser. It uses sample data only. If no browser opens, the app shows the address.

Open **Onesa account → Sign in with Onesa**. The system browser uses the Portal session from that browser or asks for sign-in. Complete Portal MFA if prompted and accept the return to Drone. The account screen lists the workspaces and roles the Portal currently grants. Use **Open my field planner** for that account’s local drafts, notes and bench records. Pre-existing unsigned drafts remain in **Open device-only planner**. Switching identities never assigns those drafts to another person. Device-local data is not synchronized to the web console.

The app exchanges a single-use authorization code through the Drone backend. It keeps the pending proof in memory and the resulting opaque credential in SecureStore. The code cannot be used twice, so the app reads the credential back to confirm that SecureStore kept it, and retries a failed or unconfirmed write twice (after 0.25 and 1 second) before asking the operator to sign in again. Account notices are fixed sentences; the app never shows platform, network or Keychain error text. If the email address is not confirmed yet, the app says so and asks for the link in the email first. If the browser handoff is cancelled or the app restarts during sign-in, start again. Opening or resuming the private planner requires a current server response. Role, revocation and session expiry are rechecked on foregrounding and every 30 seconds while active. If a check is still running when the timer fires, that tick waits for the next interval. Returning to the foreground and manual retries start a fresh check immediately. A check that gets no answer, times out or meets a server error is retried twice (after 1.5 and 3 seconds) before the planner locks, so a weak field link does not lock out an operator who was just verified. A refusal, such as revoked access or an expired session, locks or signs out at once. **Sign out of Onesa** removes the device credential and requests global sign-out. The app reports whether the Portal confirmed it.

## Implemented in the app

- Manual latitude/longitude waypoints with validation, distance review, interactive relative map, route editing and saved mission drafts.
- Security rounds, farm inspections, conservancy observation, medical-delivery and e-commerce-delivery planning templates.
- Local-only route simulation with positions explicitly identified as synthetic. Hardware position, battery and camera state remain unavailable without a verified source.
- Up to 12 device-local drafts in Expo SecureStore. At capacity, the planner preserves each saved route and prompts the operator to delete one before adding another. Concurrent saves and interrupted storage operations have regression coverage.
- Under **Aircraft**, a recoverable encrypted ground bench record captures the asset label, known firmware and companion-app versions, and four timestamped human observations. The operator can reopen it offline, share the record explicitly, or delete it.
- Under **Monitor**, choose a bench observation or a simulation review, then choose a session note or an encrypted note saved on this device. Each log holds ten notes and preserves existing entries when full.
- Camera panel explicitly reports that no live feed or supported camera integration is available; no manufacturer-app handoff or provider service is exposed.
- Safety checklist and no remote flight, mission launch, take-off, payload release, human tracking, automated surveillance or live video endpoints.

## Setup and tests

```bash
cd onesa-drone/frontend/drone/mobile
npm ci --ignore-scripts --no-audit --no-fund
npm test
npx expo install --check
npm run export
npm run ios       # Mac + Xcode
npm run android   # Android SDK
```

`ios/` and `android/` contain the platform build targets; Expo prebuild generates platform-specific Xcode/Gradle source there. The Expo runtime and host OS tools are required for compiled native acceptance. The GitHub-hosted Node tests exercise planning, simulation and secure-store business rules, not physical A77 hardware.

For a handset trial without a development server, use the [offline Android bench APK](android/README.md).

The product verification workflow also compiles Android arm64 debug and iOS arm64
simulator targets. It generates native sources from the template inside the locked
Expo package and checks that the app configuration and package lock remain unchanged.
Native output qualification checks the application ID and compiled architecture,
then retains the exact binary and a proof binding its SHA256 to the source commit,
source trees, dependencies and toolchain. iOS uses no distribution signing or
provisioning. Its main executable may carry a linker ad-hoc signature; Apple strict
verification checks an exact, bounded copy in a temporary directory outside the
unsigned app bundle. The original executable and copy must retain identical bytes
before and after verification, and the copy is removed on success or failure.
The proof labels this executable-only verification separately from the absent Apple
bundle resource seal. The original bundle and its resources remain bound by the
existing complete file-hash tree; the build does not acquire a bundle signature.
The first resolved CocoaPods and SwiftPM locks are retained for review, not presented
as previously committed locks. A successful compile is separate from launching the
app, completing simulator journeys, signing a release, and testing a device.

## Integration boundary

The CHUBORY A77 companion app has not been qualified or accepted as an Onesa integration. Onesa does not link to or recommend the vendor app, and the native camera panel does not hand off to it. Public vendor claims are not evidence of a supported SDK, authenticated telemetry or a secure camera feed. Any future bench observation is separate from Onesa, operator-led, motors-off and subject to explicit owner approval; it is not a Drone feature or flight authorization. Onesa never reverse-engineers unsafe flight commands or assumes a phone location is the drone location.

A later supported aircraft adapter must authenticate telemetry, prove source/freshness, restrict video URLs and audit every access; pass supervised flight test and operator/regulatory acceptance before any physical dispatch. Long-range wildlife patrols and medical deliveries require suitable aircraft and aviation approvals and are not supported by this prototype.

No map tiles are sent to third parties: route sketches use local SVG geometry and are not airspace maps. Do not use demo coordinates as actual airspace/terrain clearances.

## Website downloads

The public website and signed-in console read each platform’s release destination from
`frontend/drone/web/src/mobile-downloads.json`. Both currently show unavailable.
After the store has approved a public release, verify the listing’s publisher,
product name and `onesa.drone` application identifier against its release
record, then set that platform’s URL in the configuration. The other platform
remains independent. Retain the release record with the change and run
`npm --prefix frontend run test:unit` and the browser checks before promotion.

For a signed direct Android APK or an approved iOS public beta, follow the [companion release and verification procedure](DISTRIBUTION.md).

For a local development build, set `EXPO_PUBLIC_DRONE_DEV_ORIGIN` before starting Metro to the Drone API origin reachable from the simulator. Use `http://127.0.0.1:3400` for an iOS Simulator sharing its host’s loopback. For Android, run `adb reverse tcp:3400 tcp:3400` and reverse any separate loopback Portal port as well. The issuer, callback and system browser must agree on reachable origins. Release builds always use `https://drone.onesa.eu`. Use a separate checkout and disposable accounts for local testing.
