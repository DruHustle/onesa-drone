# Installed iPhone qualification

The hosted account, debug planner and standalone Release planner jobs use Xcode
26.6, the installed iOS 26.4.1 runtime and iPhone 17 Pro device type. This is the
pairing that completed strict boot readiness and the real standalone planner test
in [run 43862391469](https://github.com/DruHustle/onesa-drone/actions/runs/43862391469).
The default highest-runtime selection subsequently failed OS migration twice in
[account job 133282252846](https://github.com/DruHustle/onesa-drone/actions/runs/43862391407/job/133282252846),
before the application or account fixture was reached. A different runtime is a
separate qualification choice, not an automatic fallback.

`select_simulator.py` resolves the configured version from `simctl list runtimes`
and requires its available iPhone pairing in `simctl list devices`. A runtime's
identifier can say `iOS-26-4` while its actual version is `26.4.1`; selection checks
the version metadata. Missing or partial configuration fails without downloading
another runtime. CI sets both `ONESA_IOS_UI_RUNTIME_VERSION` and
`ONESA_IOS_UI_DEVICE_TYPE`. Local development may omit both to exercise its newest
installed iPhone/runtime; the actual selection is printed and retained in the
account receipt, and does not substitute for hosted qualification.

`boot.py` requires a terminal successful boot, since `simctl bootstatus` can return
zero even when data migration fails. Setup may replace its own fresh simulator
once before installing any certificate or application. Failure to boot the second
device fails the job. There is no retry of a failed account or planner test, and
exactly one successful required XCTest with zero failed/skipped tests is required.
No physical device, aircraft interface, provider or production account is used.

Both Debug UI paths compile and verify the complete Metro entry response before
launching XCTest. A listening `/status` endpoint alone does not establish bundle
readiness. Both profiles require the debug account module. The planner profile
also requires its offline planner labels; the account profile requires the exact
loopback fixture origin. Both retain the 120-second preparation bound, response size/type
checks and redirect/proxy refusal. Only fixed metadata and a digest leave the
preflight. The actual UI, encrypted-draft persistence and hardware-lock assertions
remain independent and keep their original deadlines. Standalone Release still
runs its bundled application without Metro.

Both Debug UI paths boot the fresh simulator first, on an otherwise idle runner
(booting straight after a native compile timed out twice on 24 Nov). They then compile
the app and UI test runner with `build-for-testing` while the simulator finishes
its first-boot work, start Metro, and run the selected test with
`test-without-building` against those exact products. A fresh simulator starts about
two hundred first-boot processes (posters, Photos, Spotlight, intelligence
services). Locally they used 1.5 to 3 cores for about four minutes, while a
long-idle simulator averaged about half a core with short spikes. Hosted macOS
runners have 3 CPUs and 7 GB. Before the timed test starts, the script waits until
the simulator's own processes have averaged under one core over the last three
five-second windows, or eight minutes at most. If the simulator cannot be
measured, it uses host CPU idle (a mean of at least 60%) instead. It prints
`ONESA_IOS_UI_SETTLE` with the outcome and basis. This wait never fails the run. Each phase prints `ONESA_IOS_UI_PHASE` with its duration. On exit
the script prints `ONESA_IOS_UI_RESOURCES` with each phase's peak one-minute load,
peak swap use, lowest free-memory percentage and swap-out volume. Only those
numbers leave the private sample file. On an account failure the summary also
gives each checkpoint's first arrival in whole seconds since the test began, the
test duration, and fixed XCTest categories for failures that carry no assertion
(execution allowance, runner restart or interruption, crash, UI query,
accessibility or idle timeouts, lost test manager, app not running).

Even after the settle, a hosted runner has stalled single accessibility snapshots:
XCTest reported "Failed to get matching snapshots: Timed out while evaluating UI
query." about 70 seconds into the planner's wait for its first screen, and failed
the test at that line. Both UI tests therefore tolerate up to three such stalls per
test. Each prints `ONESA_PLANNER_UI_QUERY_STALLED` or the `ui-query-stalled`
checkpoint, and the interrupted wait gets back the time the stall took. Every wait
must still observe its expected state, and every other XCTest issue fails the test
as before. A local probe that froze the app confirmed XCTest's wording and that an
unsuppressed stall ends the test at once, with its source line and without
restarting the test runner.

The account test also reads a relaunched app while React Native is still
replacing its first screen's views. On a hosted run, XCTest recorded "Failed to
get matching snapshot" and three further issues during the administrator's cold
launch. None came from the test's own assertions, and the same waits then found
the signed-out account screen. Because the issues were recorded, XCTest still
stopped the test at its next suspension point. A wait's predicate only reads
element state, so the account test treats an element-read issue raised inside one
(a stalled or failed snapshot, an undetermined hit point, a missing match or an
automation issue) as "not yet" for that poll, up to six per test. Each prints the
`poll-issue-tolerated` checkpoint and its fixed kind. The wait gets back the time
the read took and must still observe its state before its deadline. Issues outside
a predicate, and every other kind, still fail the test.

On another hosted run, the member's cold sign-in completed its code exchange.
The app then stayed in the foreground for 45 seconds without its account screen:
no sign-in button, no notice and no returned account were visible to XCTest. A modal
iOS prompt to save the password just submitted in the sign-in sheet hides the app
this way. While waiting for the returned account, the test therefore declines
that prompt once ("Not Now", only beside password wording; the product shows
neither) and prints the `password-save-declined` checkpoint. The wait must still
find the account. A failed wait now also reports which screen or overlay held the
app, as fixed names: the account heading, the planner's account entry, "Open my
field planner", an app or SpringBoard alert, an app sheet, the password prompt, or a
React Native development error overlay.

After a cold sign-in, the browser callback and the stored-session check have
separate 45-second windows. Only after the code exchange and the Keychain write does
the app lock its account screen while still contacting Onesa: a disabled `Check
connection` beside "Contacting Onesa…". Seeing that ends the callback wait and prints
`session-verifying`. The account reads then get their own window: three 12-second
reads and the 1.5- and 3-second backoffs take up to 40.5 seconds. A fast check goes
straight to the requested identity. An enabled `Check connection` is the final
reconnect prompt and does not count. The test still requires the requested identity,
role, private planner and Keychain relaunch.

The administrator's cold account step has failed differently on hosted runners:
about two seconds after its first fixture read began, xcodebuild restarted the test
runner, with no account test source line and no tolerated stall. That is a runner
exit, crash or kill, not a recorded stall. To tell these apart, the account test
flushes each public line as it prints it and prints a fixed category for every
XCTest issue (`ONESA_ACCOUNT_ISSUE role:state:kind:tolerated|recorded`). The
diagnostics add `xctest_timeline`, the last sixteen fixed XCTest events with the
checkpoint before each and XCTest's whole-second activity time. After any failed UI
test, `ONESA_IOS_UI_CRASH_REPORTS` summarizes host crash reports written since the
test began for the runner, app, browser, SpringBoard, test manager or accessibility
processes. It keeps only allowlisted exception, signal and termination names, the
integer code, fixed message categories and code symbols, never paths or messages.
Each summary also gives the whole seconds after the test began when the report was
written. A report whose faulting frame is `os_fault_with_payload` is marked
`non_fatal_fault`: the system recorded an API misuse and the process kept running,
so it does not explain a later failed step. The app's XPC misuse fault on the first
sign-in tap is one of these.

When the warm sign-in returns to a signed-out account screen, the account probe also
reports the app's fixed notices for a session it could not establish or keep, a
timeout and an unexpected failure. The app shows those fixed notices instead of
platform, network or Keychain error text, so the probe can name every outcome.
The fixture holds the warm exchange response while it checks the new session's
subject, without blocking its other ports or the test's receipt reads.

The Debug test build disables the compiler index store to keep disposable editor
index records from exhausting runner storage. All source compilation and the
complete selected XCTest remain required. The hosted Debug planner boots its
fresh simulator before the standalone native compile proof, matching the startup
order that passed in the Release planner. The generic arm64 build and its
provenance checks still run before producing combined Debug evidence.

The XCTest receipt client uses the public CA generated by that fixture run as
its only trust anchor for the verified loopback TLS host. It disables proxy
settings and refuses redirects. The installed app and its system browser keep
using the simulator keychain. On failure, the harness retains fixed trust
observations and bounded Foundation error codes. Receipt reads are idempotent
GETs: after a timeout, connection or unclassified transport error (a hosted run
once failed one read with CFNetwork error 310), the client retries with a fresh
session for up to 60 seconds and records `fixture-read-retried`. It never repeats the
session-expiry POST, a cancellation or a TLS refusal. Every read also has its own
deadline (the request timeout plus five seconds), enforced from a background queue
and independent of URLSession. Hosted runs had stalled the first receipt read of a
run for about 15 minutes with no transport error and no trust verdict; such a read now
ends as `deadline` and is retried. The trust delegate records `evaluating` before
it calls into the system trust service, so a stall there is visible. Before teardown the host reads
the fixture receipt again and checks Portal and Drone database readiness. The
published summary omits request, certificate and exception details.

Portal's iOS browser origin uses `localhost`. The local fixture serves it on
both `127.0.0.1` and `::1`, and the host verifies the IPv6 listener with the
generated CA and `localhost` hostname before the simulator starts.

On hosted macOS runners the first identity request of a run has been slow or
failed to redirect while every later one succeeded. Before the simulator
starts, the host therefore requests Portal's
public key set through the same TLS proxy, Portal API route, rate-limit write
and OIDC provider. It retries at most twice and fails early with a fixed
message if Portal cannot answer. Only per-attempt status codes and whole
seconds are printed. This touches no authorize, interaction, credential or
native start counter, so every installed-app assertion is unchanged.

The warmup cannot help once the simulator is busy. On 12 Dec 2026 three hosted
attempts at one commit failed during the first cold sign-in, while the load was
250-600 and the runner was swapping:
- the first authorize took 23 seconds and Portal's 20-second proxy limit returned 503;
- the next took 16 seconds and the receipt reads then missed their deadlines;
- the third lost a TLS read.

The fixture's servers do little work but waited for CPU and disk like
everything else. Two changes keep them responsive:
- **PostgreSQL without fsync:** the cluster is created fresh for each run and
  then thrown away, so it runs with `fsync`, `synchronous_commit` and
  `full_page_writes` off. SQL behaviour is unchanged; only crash durability is
  given up.
- **Raised priority on hosted runners:** on GitHub-hosted runners, each
  fixture server's process group (PostgreSQL, Portal API, Drone API and the TLS
  proxy) is raised to nice -10 with non-interactive sudo, so it is scheduled
  ahead of the simulator's first-boot work. A local run is never reniced and
  never asked for a password.

`ONESA_FIXTURE_PRIORITY` prints each server's outcome (`raised`, `skipped` or
`refused`). A refusal never fails the run.

The same runners have also left the first cold sign-in's system browser on a
blank sheet after Portal redirected it: the sign-in page was never requested,
and the test's accessibility queries of the loading WebKit sheet took tens of
seconds each. A cold sign-in therefore reads a key-protected fixture receipt
counting Portal sign-in forms whose interaction data loaded with status 200.
After the OS consent clears, the test polls only that receipt over HTTP, for up
to 120 seconds, and inspects the browser's accessibility tree once the count
rises. It records `portal-page-served` or `portal-page-not-served`.

A local run later showed the warm sign-in succeed at the server (Portal reused
its session and redirected straight back; the app's code exchange returned 200)
while the test kept polling full WebKit snapshots of the closing sheet, until one
timed out under load. The receipt therefore also counts native code exchanges.
A warm sign-in waits, over HTTP only, for either a served Portal page or a new
exchange. After an exchange it records `portal-session-reused` and inspects only
the product for its signed-in state; after a served page it looks for the
"Continue as" control as before. The receipt holds two bounded counts, refuses
requests without the fixture key, and starts at zero before the simulator boots.

The Portal browser receipt splits authorize answers that are not redirects into
2xx, 4xx, 5xx and other status classes, and keeps the slowest authorize answer in
whole seconds. On failure, the account suite also reports whether the browser
shows Portal's fixed protocol-error text, the proxy's unavailable text or its
rejected-redirect text. Swift task cancellation, CFNetwork and Cocoa errors from
the XCTest receipt client get their own bounded error domains instead of `other`.

The harness checks SpringBoard's localhost sign-in alert before and after each
browser accessibility lookup. Once the alert appears, it gives the exact enabled,
hittable Continue control ten seconds to become actionable. Each tap uses that
control's current frame, bounded by the verified alert and foreground application.
The harness permits one repeat only while the same consent is present. Portal
must appear after the alert is dismissed. Fixed tapped, retried and dismissed
checkpoints distinguish a retained OS prompt from a missing issuer form.
Preparation refreshes both copied XCTest sources even when the generated native
target already exists, so repeated local qualification runs use current helpers.

WebKit may expose an embedded authentication form outside the first web view,
with HTML labels as neighbouring text nodes. The account suite checks all active
browser surfaces and accepts an owning-app form only while the Safari service is
running and the exact Portal heading, remember control and cancel action are
present. Unnamed inputs must have a unique type in that verified form; after MFA
adds another text input, the previously entered fixture email must remain unique
by its exact value. Keyboard input is verified before submission, including the
secure-field length. Member/admin cold and warm sign-in, MFA, issuer request
counts, scoped expiry, immutable subject, Keychain relaunch and logout checks all
remain mandatory. Only fixed failure-state flags leave the private test output.

The private log also records fixed browser owner states, semantic consent presence,
native touch completion, WebView query progress/counts and expected issuer landmark
presence. The public reducer retains at most 64 observations and rejects unknown
names and out-of-range values. Counts saturate at eight. Navigation values mean
waiting (0), before consent touch (1), consent dismissed (2), and failed wait (3).
No observed text, URL, hierarchy, screenshot or error description is published.
When the verified OS consent prompt remains visible, failure reporting does not
query the covered browser tree; the original account assertion still fails.

## Locked iOS dependency transport

The 2 December 2026 dev run 46908024087 failed on an upstream React Native 0.88.1 release archive transfer (curl exit 56), before iOS compilation. All iOS pod-install paths now use `install-pods.sh`, which validates the installed version against the package lock and scopes bounded transfer recovery to official, exact-version React Native prebuilt archives. It does not retry the whole workflow, switch build configurations, suppress checksum failures, or alter unrelated pod traffic. The unsigned hosted qualification caches only the four core/dependencies debug/release archives using the exact lockfile and runner architecture; React Native still validates cached bytes. Protected release preparation does not restore this Actions cache. `node --test scripts/test_rn_curl.mjs` verifies routing and failure preservation. Actual Xcode qualification remains required.
