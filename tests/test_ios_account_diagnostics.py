import unittest
import json
import tempfile
from pathlib import Path

from scripts.ios_account_diagnostics import summarize
from scripts.acceptance.native_start_diagnostics import (
    read_portal_browser_diagnostics, read_service_start_failure, read_start_diagnostics,
)


class IOSAccountDiagnosticsTests(unittest.TestCase):
    def test_private_text_is_never_returned(self):
        result = summarize("""
Test Case '-[AccountTests testPortalSignInAndSystemCallback]' started.
ONESA_ACCOUNT_CHECKPOINT member:cold:start
ONESA_ACCOUNT_CHECKPOINT member:cold:account-screen-ready
ONESA_ACCOUNT_CHECKPOINT member:cold:consent-tapped
ONESA_ACCOUNT_CHECKPOINT member:cold:consent-retried
ONESA_ACCOUNT_CHECKPOINT member:cold:consent-dismissed
ONESA_ACCOUNT_CHECKPOINT member:cold:credentials-filled
ONESA_ACCOUNT_CHECKPOINT member:cold:credentials-filled
ONESA_ACCOUNT_CHECKPOINT member:cold:private-planner-open
/private/secret/AccountTests.swift:53: error: XCTAssertTrue failed - secret@example.test
https://issuer.invalid/callback?code=secret
Type 'private password'
ONESA_ACCOUNT_CHECKPOINT admin:warm:https://private.invalid
""")
        self.assertEqual(result, {
            "checkpoints": ["member:cold:start", "member:cold:account-screen-ready", "member:cold:consent-tapped", "member:cold:consent-retried", "member:cold:consent-dismissed", "member:cold:credentials-filled", "member:cold:private-planner-open"],
            "categories": ["test-started", "assertion-failed"],
            "account_test_source_lines": [53],
            "xctest_timeline": [{"event": "account-source-issue", "after": "member:cold:private-planner-open", "at": None}],
        })

    def test_checkpoint_times_and_unasserted_failures_are_bounded(self):
        result = summarize("""
Test Case '-[AccountTests testPortalSignInAndSystemCallback]' started.
ONESA_ACCOUNT_CHECKPOINT member:cold:start
ONESA_ACCOUNT_CHECKPOINT_AT member:cold:start:3
ONESA_ACCOUNT_CHECKPOINT_AT member:cold:start:9
ONESA_ACCOUNT_CHECKPOINT_AT member:cold:start-receipt-requested:41
ONESA_ACCOUNT_CHECKPOINT_AT member:cold:fixture-read-retried:52
ONESA_ACCOUNT_CHECKPOINT member:warm:portal-session-reused
ONESA_ACCOUNT_CHECKPOINT_AT member:warm:portal-session-reused:140
ONESA_ACCOUNT_CHECKPOINT admin:cold:ui-query-stalled
ONESA_ACCOUNT_CHECKPOINT_AT admin:cold:ui-query-stalled:340
ONESA_ACCOUNT_CHECKPOINT_AT member:cold:submitted:100000
ONESA_ACCOUNT_CHECKPOINT_AT member:cold:submitted:-1
ONESA_ACCOUNT_CHECKPOINT_AT member:cold:submitted:07
ONESA_ACCOUNT_CHECKPOINT_AT member:cold:https://private.invalid:5
ONESA_ACCOUNT_CHECKPOINT_AT member:cold:submitted:5 private
ONESA_ACCOUNT_FIXTURE_TLS member:cold:evaluating
ONESA_ACCOUNT_FIXTURE_TRANSPORT member:cold:deadline
ONESA_ACCOUNT_FIXTURE_TRANSPORT member:cold:stalled
AccountTests.testPortalSignInAndSystemCallback() : Test exceeded execution time allowance of 10 minutes - private
Restarting after unexpected exit, crash, or test timeout in AccountTests.testPortalSignInAndSystemCallback()
Failed to get matching snapshot: Timed out while evaluating UI query for private@example.test
The test runner hung before establishing connection.
Unable to monitor event loop for private
Failed to terminate eu.onesa.drone app
Test Case '-[OnesaDroneSimulatorUI.AccountTests testPortalSignInAndSystemCallback]' failed (612.345 seconds).
""")
        self.assertEqual(result["checkpoint_seconds"], {
            "member:cold:start": 3, "member:cold:start-receipt-requested": 41,
            "member:cold:fixture-read-retried": 52, "member:warm:portal-session-reused": 140,
            "admin:cold:ui-query-stalled": 340,
        })
        self.assertEqual(result["checkpoints"], ["member:cold:start", "member:warm:portal-session-reused",
                                                 "admin:cold:ui-query-stalled"])
        self.assertEqual(result["test_seconds"], 612)
        self.assertEqual(result["categories"], [
            "test-started", "test-failed", "execution-time-exceeded", "runner-restarted", "ui-query-timeout",
            "test-runner-interrupted", "accessibility-unavailable", "app-not-running",
        ])
        self.assertEqual(result["fixture_transport_failures"], ["member:cold:deadline"])
        self.assertEqual(result["fixture_trust_observations"], ["member:cold:evaluating"])
        self.assertNotIn("private", json.dumps(result))
        self.assertNotIn("@", json.dumps(result))

    def test_xctest_timeline_keeps_only_fixed_events_in_order(self):
        result = summarize("""
Test Case '-[OnesaDroneSimulatorUI.AccountTests testPortalSignInAndSystemCallback]' started.
    t =   306.10s Open eu.onesa.drone
ONESA_ACCOUNT_CHECKPOINT admin:cold:start
    t =   320.50s     Checking existence of `"private@example.test" StaticText`
/Users/runner/private/AccountTests.swift:752: error: -[OnesaDroneSimulatorUI.AccountTests testPortalSignInAndSystemCallback] : Failed to get matching snapshot: Timed out while evaluating UI query for private@example.test
ONESA_ACCOUNT_ISSUE admin:cold:ui-query-timeout:tolerated
ONESA_ACCOUNT_ISSUE admin:cold:ui-query-timeout:tolerated
ONESA_ACCOUNT_ISSUE admin:cold:https://private.invalid:tolerated
ONESA_ACCOUNT_ISSUE admin:cold:other:recorded private
ONESA_ACCOUNT_CHECKPOINT admin:cold:account-screen-ready
ONESA_ACCOUNT_CHECKPOINT admin:cold:https://private.invalid
<unknown>:0: error: -[OnesaDroneSimulatorUI.AccountTests testPortalSignInAndSystemCallback] : private text
/Users/runner/private/XCUIElement.swift:12: error: private
OnesaDroneSimulatorUI-Runner (4242) encountered an error (private@example.test)
Restarting after unexpected exit, crash, or test timeout in AccountTests.testPortalSignInAndSystemCallback(); private
    t =   392.10s Tear Down
    t = 100000.00s Tear Down
Test Case '-[OnesaDroneSimulatorUI.AccountTests testPortalSignInAndSystemCallback]' failed (392.345 seconds).
""")
        self.assertEqual(result["xctest_timeline"], [
            {"event": "account-source-issue+snapshot-failed+ui-query-timeout", "after": "admin:cold:start", "at": 320},
            {"event": "issue-ui-query-timeout:tolerated", "after": "admin:cold:start", "at": 320},
            {"event": "unknown-location-issue", "after": "admin:cold:account-screen-ready", "at": 320},
            {"event": "other-source-issue", "after": "admin:cold:account-screen-ready", "at": 320},
            {"event": "runner-error", "after": "admin:cold:account-screen-ready", "at": 320},
            {"event": "runner-restarted", "after": "admin:cold:account-screen-ready", "at": 320},
            {"event": "tear-down", "after": "admin:cold:account-screen-ready", "at": 392},
            {"event": "test-failed", "after": "admin:cold:account-screen-ready", "at": 392},
        ])
        self.assertNotIn("private", json.dumps(result))
        self.assertNotIn("@", json.dumps(result))
        many = "\n".join(f"    t = {n}.0s Tear Down\nTest Case 'AccountTests testPortalSignInAndSystemCallback' failed"
                          for n in range(40))
        self.assertEqual(len(summarize(many)["xctest_timeline"]), 16)

    def test_verification_progress_is_distinct_from_returned_identity(self):
        result = summarize("""
ONESA_ACCOUNT_CHECKPOINT member:cold:submitted
ONESA_ACCOUNT_CHECKPOINT member:cold:session-verifying
ONESA_ACCOUNT_CHECKPOINT member:cold:session-verifying
ONESA_ACCOUNT_CHECKPOINT member:cold:session-verifying-extra
ONESA_ACCOUNT_CHECKPOINT member:cold:identity-returned
""")
        self.assertEqual(result["checkpoints"], [
            "member:cold:submitted", "member:cold:session-verifying", "member:cold:identity-returned",
        ])

    def test_tolerated_element_read_issues_keep_their_fixed_kind_and_checkpoint(self):
        result = summarize("""
Test Case '-[OnesaDroneSimulatorUI.AccountTests testPortalSignInAndSystemCallback]' started.
ONESA_ACCOUNT_CHECKPOINT admin:cold:start
    t =   315.20s Checking existence of `"private@example.test" Button`
ONESA_ACCOUNT_ISSUE admin:cold:snapshot-failed:tolerated
ONESA_ACCOUNT_CHECKPOINT admin:cold:poll-issue-tolerated
ONESA_ACCOUNT_CHECKPOINT_AT admin:cold:poll-issue-tolerated:315
    t =   316.40s Checking hittability of private
ONESA_ACCOUNT_ISSUE admin:cold:hit-point-unavailable:tolerated
ONESA_ACCOUNT_ISSUE admin:cold:element-not-found:recorded
ONESA_ACCOUNT_ISSUE admin:cold:hit-point-unavailable:private
ONESA_ACCOUNT_CHECKPOINT admin:cold:account-screen-ready
ONESA_ACCOUNT_CHECKPOINT admin:cold:password-save-declined
Test Case '-[OnesaDroneSimulatorUI.AccountTests testPortalSignInAndSystemCallback]' passed (600.000 seconds).
""")
        self.assertEqual(result["checkpoints"], ["admin:cold:start", "admin:cold:poll-issue-tolerated",
                                                 "admin:cold:account-screen-ready", "admin:cold:password-save-declined"])
        self.assertEqual(result["checkpoint_seconds"], {"admin:cold:poll-issue-tolerated": 315})
        self.assertEqual(result["xctest_timeline"], [
            {"event": "issue-snapshot-failed:tolerated", "after": "admin:cold:start", "at": 315},
            {"event": "issue-hit-point-unavailable:tolerated", "after": "admin:cold:poll-issue-tolerated", "at": 316},
            {"event": "issue-element-not-found:recorded", "after": "admin:cold:poll-issue-tolerated", "at": 316},
        ])
        self.assertNotIn("private", json.dumps(result))
        self.assertNotIn("@", json.dumps(result))

    def test_build_failure_is_distinct_from_account_assertion(self):
        result = summarize("/private/source.swift:10:3: error: secret\n** TEST BUILD FAILED **")
        self.assertEqual(result["categories"], ["test-build-failed", "compiler-error"])
        self.assertEqual(result["checkpoints"], [])

    def test_unknown_failure_stays_unknown(self):
        self.assertEqual(summarize("private unexpected message")["categories"],
                         ["unclassified-failure"])

    def test_disk_exhaustion_is_reported_without_private_build_paths(self):
        result = summarize("error: error opening /private/account-secret/cache.d: No space left on device\n"
                           "Command CompileC failed with a nonzero exit code\n** TEST FAILED **")
        self.assertEqual(result["categories"], ["test-run-failed", "disk-space-exhausted"])
        self.assertEqual(result["checkpoints"], [])
        self.assertNotIn("account-secret", json.dumps(result))

    def test_keyboard_errors_return_only_the_fixed_category(self):
        result = summarize("Failed to synthesize event for private-user: Neither element nor any descendant has keyboard focus")
        self.assertEqual(result["categories"], ["keyboard-focus-missing", "input-event-unavailable"])
        self.assertNotIn("private-user", json.dumps(result))

    def test_receipt_transport_failures_keep_only_whole_bounded_categories(self):
        valid = "ONESA_ACCOUNT_FIXTURE_TRANSPORT member:cold:tls\r\n"
        result = summarize(valid * 20 + """
ONESA_ACCOUNT_FIXTURE_TRANSPORT admin:warm:timeout
ONESA_ACCOUNT_FIXTURE_TRANSPORT admin:warm:connection private-request
ONESA_ACCOUNT_FIXTURE_TRANSPORT member:cold:tls?private-url
ONESA_ACCOUNT_FIXTURE_TRANSPORT private-account:cold:connection
ONESA_ACCOUNT_FIXTURE_TRANSPORT admin:warm:https://private.invalid
""")
        self.assertEqual(result["fixture_transport_failures"], ["member:cold:tls", "admin:warm:timeout"])
        self.assertNotIn("private", json.dumps(result))

    def test_receipt_error_details_accept_only_named_domains_codes_and_trust_states(self):
        result = summarize("""
ONESA_ACCOUNT_FIXTURE_TLS member:cold:verified
ONESA_ACCOUNT_FIXTURE_TLS admin:warm:rejected
ONESA_ACCOUNT_FIXTURE_TLS admin:warm:rejected private-details
ONESA_ACCOUNT_FIXTURE_TLS admin:warm:https://private.invalid
ONESA_ACCOUNT_FIXTURE_ERROR member:cold:primary:url:-1022
ONESA_ACCOUNT_FIXTURE_ERROR member:cold:underlying:osstatus:-9807
ONESA_ACCOUNT_FIXTURE_ERROR member:cold:underlying:osstatus:-9807
ONESA_ACCOUNT_FIXTURE_ERROR admin:warm:primary:posix:61
ONESA_ACCOUNT_FIXTURE_ERROR admin:warm:primary:other:0
ONESA_ACCOUNT_FIXTURE_ERROR admin:warm:primary:private:-1
ONESA_ACCOUNT_FIXTURE_ERROR admin:warm:primary:url:-3001
ONESA_ACCOUNT_FIXTURE_ERROR admin:warm:primary:posix:256
ONESA_ACCOUNT_FIXTURE_ERROR admin:warm:primary:other:-1
ONESA_ACCOUNT_FIXTURE_ERROR admin:warm:primary:url:-12 private-details
ONESA_ACCOUNT_FIXTURE_ERROR admin:cold:primary:cancellation:0
ONESA_ACCOUNT_FIXTURE_ERROR admin:cold:primary:cancellation:1
ONESA_ACCOUNT_FIXTURE_ERROR admin:cold:underlying:cfnetwork:-1005
ONESA_ACCOUNT_FIXTURE_ERROR admin:cold:underlying:cfnetwork:1001
ONESA_ACCOUNT_FIXTURE_ERROR admin:cold:primary:cocoa:4864
ONESA_ACCOUNT_FIXTURE_ERROR admin:cold:primary:cocoa:-1
""")
        self.assertEqual(result["fixture_trust_observations"], ["member:cold:verified", "admin:warm:rejected"])
        self.assertEqual(result["fixture_error_codes"], [
            "member:cold:primary:url:-1022", "member:cold:underlying:osstatus:-9807",
            "admin:warm:primary:posix:61", "admin:warm:primary:other:0",
            "admin:cold:primary:cancellation:0", "admin:cold:underlying:cfnetwork:-1005",
            "admin:cold:primary:cocoa:4864",
        ])
        self.assertNotIn("private", json.dumps(result))

    def test_browser_state_uses_only_whole_allowlisted_flags(self):
        result = summarize("""
ONESA_ACCOUNT_CHECKPOINT member:cold:sign-in-tapped
ONESA_ACCOUNT_CHECKPOINT member:cold:portal-page-not-served
ONESA_ACCOUNT_CHECKPOINT member:cold:portal-page-served-private
ONESA_ACCOUNT_CHECKPOINT member:cold:browser-wait-failed
ONESA_ACCOUNT_CHECKPOINT admin:cold:portal-page-served
ONESA_ACCOUNT_CHECKPOINT admin:cold:fixture-read-retried
ONESA_ACCOUNT_CHECKPOINT member:cold:interaction-not-observed
ONESA_ACCOUNT_CHECKPOINT member:cold:unexpected-credential-route
ONESA_ACCOUNT_CHECKPOINT admin:cold:retry-visible-form-touch
ONESA_ACCOUNT_STATE member:cold:contacting-visible
ONESA_ACCOUNT_STATE member:cold:contacting-visible
ONESA_ACCOUNT_STATE member:cold:service-unavailable-visible
ONESA_ACCOUNT_STATE admin:warm:consent-continue-visible
ONESA_ACCOUNT_STATE member:cold:app-foreground private-password
ONESA_ACCOUNT_STATE member:cold:email-field-visible?code=private
ONESA_ACCOUNT_STATE member:cold:https://issuer.invalid/private
ONESA_ACCOUNT_STATE person@example.test:cold:app-foreground
""")
        self.assertEqual(result["checkpoints"], [
            "member:cold:sign-in-tapped", "member:cold:portal-page-not-served", "member:cold:browser-wait-failed",
            "admin:cold:portal-page-served", "admin:cold:fixture-read-retried", "member:cold:interaction-not-observed",
            "member:cold:unexpected-credential-route", "admin:cold:retry-visible-form-touch",
        ])
        self.assertEqual(result["observed_states"], [
            "member:cold:contacting-visible", "member:cold:service-unavailable-visible",
            "admin:warm:consent-continue-visible",
        ])
        self.assertNotIn("private", json.dumps(result))
        self.assertNotIn("@", json.dumps(result))

    def test_start_diagnostics_publish_only_bounded_counter_shape(self):
        valid = {"version": 1, "attempts": 2, "responses200": 1,
                 "responsesOther2xx": 0, "responses3xx": 0, "responses4xx": 0,
                 "responses5xx": 1, "responsesOther": 0, "proxyErrors": 0}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "start.json"
            self.assertEqual(read_start_diagnostics(path), {"status": "not-recorded"})
            path.write_text(json.dumps(valid))
            self.assertEqual(read_start_diagnostics(path), {"status": "recorded", **valid})
            for invalid in [
                valid | {"url": "https://issuer.invalid/?code=private"},
                valid | {"attempts": True}, valid | {"version": True},
                valid | {"attempts": -1}, valid | {"attempts": 1000},
                valid | {"responses200": "private"},
                {"attempts": 1}, [valid], None,
            ]:
                with self.subTest(invalid=type(invalid).__name__):
                    path.write_text(json.dumps(invalid))
                    self.assertEqual(read_start_diagnostics(path), {"status": "invalid-diagnostics"})
            path.write_text("private" * 1000)
            self.assertEqual(read_start_diagnostics(path), {"status": "invalid-diagnostics"})

    def test_service_startup_diagnostics_publish_only_fixed_categories(self):
        failures = {
            "address-in-use": "[Errno 98] address already in use",
            "tls-verification": "psycopg.OperationalError: certificate verify failed",
            "database-connection": "psycopg.OperationalError: connection refused",
            "dependency-import": "ModuleNotFoundError: private module",
            "application-startup": "Application startup failed. Exiting.",
            "unclassified": "unexpected exception",
        }
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.log"
            self.assertEqual(read_service_start_failure(path), "unavailable")
            for category, failure in failures.items():
                with self.subTest(category=category):
                    path.write_text("address already in use\n" + "x" * 20_000 + "\n" + failure +
                                    "\npostgresql://fixture:synthetic-secret@localhost/example\n")
                    self.assertEqual(read_service_start_failure(path), category)

    def test_portal_browser_diagnostics_publish_no_url_or_identity(self):
        valid = {"version": 2, "tlsErrors": 1, "closedResponses": 0,
                 "authorizeRequests": 2, "authorizeRedirects": 1,
                 "authorize2xx": 0, "authorize4xx": 0, "authorize5xx": 1, "authorizeOther": 0,
                 "authorizeMaxSeconds": 21,
                 "signInPageRequests": 1, "signInPage200": 1,
                 "accountScriptRequests": 1, "accountScript200": 1,
                 "accountConfigRequests": 0, "accountConfig200": 0,
                 "interactionRequests": 1, "interaction200": 0}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "portal-browser.json"
            self.assertEqual(read_portal_browser_diagnostics(path), {"status": "not-recorded"})
            path.write_text(json.dumps(valid))
            self.assertEqual(read_portal_browser_diagnostics(path), {"status": "recorded", **valid})
            legacy = {key: value for key, value in valid.items() if not key.startswith("authorize")
                      or key in {"authorizeRequests", "authorizeRedirects"}} | {"version": 1}
            for value in (valid | {"url": "https://localhost/?code=private"},
                          valid | {"authorizeRequests": True}, valid | {"interaction200": 1000},
                          valid | {"authorizeMaxSeconds": -1}, valid | {"version": 1}, legacy,
                          {key: value for key, value in valid.items() if key != "authorize5xx"}):
                path.write_text(json.dumps(value))
                self.assertEqual(read_portal_browser_diagnostics(path), {"status": "invalid-diagnostics"})

    def test_existing_account_failure_flags_survive_sanitization(self):
        flags = ["interrupted-visible", "callback-unconfirmed-visible", "invalid-account-visible", "reconnect-visible",
                 "issuer-form-context-visible", "browser-text-field-visible", "portal-loading-visible", "portal-sign-in-visible",
                 "portal-unavailable-visible", "browser-trust-error-visible", "browser-network-error-visible",
                 "portal-protocol-error-visible", "portal-proxy-unavailable-visible", "portal-redirect-rejected-visible",
                 "session-establish-failed-visible", "session-store-failed-visible", "account-timeout-visible",
                 "account-unexpected-visible", "account-heading-visible", "planner-account-entry-visible",
                 "open-planner-visible", "app-alert-visible", "app-sheet-visible", "springboard-alert-visible",
                 "password-save-visible", "dev-error-overlay-visible"]
        text = "\n".join(f"ONESA_ACCOUNT_STATE member:cold:{flag}" for flag in flags)
        result = summarize(text + "\nONESA_ACCOUNT_STATE member:cold:reconnect-visible private-account")
        self.assertEqual(result["observed_states"], [f"member:cold:{flag}" for flag in flags])
        self.assertNotIn("private-account", json.dumps(result))
        for flag in flags:
            with self.subTest(flag=flag):
                private = summarize(f"ONESA_ACCOUNT_STATE member:cold:{flag} private-account")
                self.assertNotIn("observed_states", private)
                self.assertNotIn("private-account", json.dumps(private))


class ButtonGeometryDiagnosticsTests(unittest.TestCase):
    def test_only_bounded_fixed_geometry_is_exported(self):
        valid = {"x": 10.5, "y": 120, "width": 250, "height": 48,
                 "exists": True, "enabled": True, "hittable": True, "centerInWindow": True}
        row = "ONESA_ACCOUNT_BUTTON member:cold:before:" + json.dumps(valid)
        result = summarize(row + "\n" + row)
        self.assertEqual(result["button_geometry"], [{"scenario": "member:cold", "stage": "before", **valid}])
        for bad in [valid | {"label": "private@example.test"}, valid | {"x": True},
                    valid | {"width": -1}, valid | {"x": float("nan")},
                    valid | {"height": 10001}, valid | {"hittable": "secret"}]:
            result = summarize("ONESA_ACCOUNT_BUTTON member:cold:failure:" + json.dumps(bad))
            self.assertNotIn("button_geometry", result)
            self.assertNotIn("private", json.dumps(result))

    def test_fixed_timeout_and_tls_categories_are_retained_without_text(self):
        result = summarize("ONESA_ACCOUNT_STATE member:cold:timeout-failure-visible\n"
                           "ONESA_ACCOUNT_STATE member:cold:tls-failure-visible\n"
                           "ONESA_ACCOUNT_STATE member:cold:tls-failure-visible secret")
        self.assertEqual(result["observed_states"], ["member:cold:timeout-failure-visible",
                                                     "member:cold:tls-failure-visible"])


class BrowserObservationDiagnosticsTests(unittest.TestCase):
    def test_fixed_transition_records_preserve_consent_owner_and_query_progress(self):
        rows = ["member:warm:navigation:none:0", "member:warm:state:product:4",
                "member:warm:consent:springboard:1", "member:warm:touch:product:0",
                "member:warm:touch:product:1", "member:warm:navigation:none:3",
                "member:warm:query:authentication:0", "member:warm:query:authentication:1",
                "member:warm:webviews:authentication:8", "member:warm:heading:authentication:1",
                "member:warm:remember:authentication:0", "member:warm:cancel:authentication:1"]
        result = summarize("\n".join("ONESA_ACCOUNT_UI " + row for row in rows))
        self.assertEqual(result["browser_observations"], [
            {"scenario": ":".join(parts[:2]), "event": parts[2], "owner": parts[3], "value": int(parts[4])}
            for parts in (row.split(":") for row in rows)
        ])

    def test_private_unknown_or_out_of_domain_values_are_never_exported(self):
        for row in ["member:warm:state:product:5", "member:cold:touch:product:2",
                    "member:cold:consent:none:8", "member:warm:navigation:none:4",
                    "member:cold:webviews:authentication:9", "member:cold:webviews:authentication:-1",
                    "member:cold:webviews:authentication:1.0", "member:cold:query:safari:true",
                    "member:cold:heading:authentication:1 private-password",
                    "member:cold:remember:authentication:0?code=secret", "member:cold:cancel:secret:1",
                    "secret@example.test:cold:state:product:4", "member:cold:https://issuer.invalid:product:1",
                    "member:cold:state:product:04", "member:cold:state:product:4\nprivate-password"]:
            with self.subTest(row=row):
                result = summarize("private-password ONESA_ACCOUNT_UI " + row)
                self.assertNotIn("browser_observations", result)
                result = summarize("ONESA_ACCOUNT_UI " + row)
                if row.endswith("\nprivate-password"):
                    self.assertEqual(len(result["browser_observations"]), 1)
                else:
                    self.assertNotIn("browser_observations", result)
                self.assertNotIn("private-password", json.dumps(result))
                self.assertNotIn("secret", json.dumps(result))
                self.assertNotIn("@", json.dumps(result))

    def test_history_is_bounded_and_repeated_polls_are_coalesced(self):
        same = "ONESA_ACCOUNT_UI member:warm:consent:springboard:1\n"
        result = summarize(same * 200)
        self.assertEqual(len(result["browser_observations"]), 1)
        rows = [f"ONESA_ACCOUNT_UI member:warm:query:authentication:{i % 2}\n" for i in range(200)]
        result = summarize("".join(rows))
        self.assertEqual(len(result["browser_observations"]), 64)
        self.assertEqual(result["browser_observations"][-1]["value"], 1)
