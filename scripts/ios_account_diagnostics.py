"""Reduce private XCTest output to fixed account stages and bounded source locations."""

import json
import math
import re
import sys
from pathlib import Path


PHASES = (
    r"(start|account-screen-ready|start-receipt-requested|sign-in-touch-requested|sign-in-tapped|"
    r"consent-tapped|consent-retried|consent-dismissed|portal-page-served|portal-session-reused|portal-page-not-served|browser-wait-failed|browser-ready|credentials-filled|mfa-visible|submitted|"
    r"unexpected-credential-route|interaction-not-observed|fixture-read-retried|ui-query-stalled|poll-issue-tolerated|password-save-declined|retry-visible-form-touch|retry-unobserved-start-touch|"
    r"session-verifying|identity-returned|private-planner-open|keychain-restored|central-logout)"
)


# XCTest framework events, in log order. Only these fixed names, the last
# fixed checkpoint before each event and XCTest's own whole-second activity
# time are exported; never the line itself.
EVENTS = (
    ("account-source-issue", r"AccountTests\.swift:\d{1,4}(?::\d+)?: error:"),
    ("unknown-location-issue", r"^<unknown>:0: error:"),
    ("other-source-issue", r"^(?![^\r\n]*AccountTests\.swift)[^\r\n]*\.(?:swift|m|mm|h):\d+(?::\d+)?: error:"),
    ("snapshot-failed", r"(?i)failed to get matching snapshot"),
    ("ui-query-timeout", r"(?i)timed out while evaluating ui query"),
    ("runner-restarted", r"(?i)restarting after unexpected exit, crash, or test timeout"),
    ("runner-error", r"(?i)\bencountered an error\b"),
    ("test-crashed", r"(?i)\bcrashed with signal\b|\btest crashed\b"),
    ("signal-kill", r"(?i)\bsignal kill\b|\bSIGKILL\b"),
    ("signal-abort", r"(?i)\bsignal abrt\b|\bSIGABRT\b"),
    ("signal-trap", r"(?i)\bsignal trap\b|\bSIGTRAP\b"),
    ("signal-segv", r"(?i)\bsignal segv\b|\bSIGSEGV\b"),
    ("lost-connection", r"(?i)lost connection to"),
    ("app-not-running", r"(?i)\bis not running\b"),
    ("tear-down", r"^\s*t =\s+\d{1,5}(?:\.\d+)?s Tear Down\b"),
    ("test-failed", r"Test Case .*testPortalSignInAndSystemCallback.* failed"),
)


def timeline(text):
    events, after, at = [], None, None
    for line in text.splitlines():
        moment = re.match(r"^\s*t =\s+(\d{1,5})(?:\.\d+)?s ", line)
        if moment:
            at = int(moment.group(1))
        reached = re.match(r"^ONESA_ACCOUNT_CHECKPOINT (member|admin):(cold|warm):" + PHASES + r"\r?$", line)
        if reached:
            after = ":".join(reached.groups())
            continue
        issue = re.match(r"^ONESA_ACCOUNT_ISSUE (member|admin):(cold|warm):"
                         r"(ui-query-timeout|snapshot-failed|hit-point-unavailable|element-not-found|"
                         r"assertion|thrown|exception|system|runtime|automation|other):"
                         r"(tolerated|recorded)\r?$", line)
        names = ["issue-" + ":".join(issue.groups()[2:])] if issue else [
            name for name, pattern in EVENTS if re.search(pattern, line)]
        if names:
            event = {"event": "+".join(names), "after": after, "at": at}
            if not events or events[-1] != event:
                events.append(event)
    return events[-16:]


def summarize(text):
    checkpoints = []
    for role, state, phase in re.findall(
        r"ONESA_ACCOUNT_CHECKPOINT (member|admin):(cold|warm):" + PHASES + r"(?![\w-])", text
    ):
        value = f"{role}:{state}:{phase}"
        if value not in checkpoints:
            checkpoints.append(value)
    # First arrival at each checkpoint, in whole seconds since the test began.
    checkpoint_seconds = {}
    for role, state, phase, seconds in re.findall(
        r"^ONESA_ACCOUNT_CHECKPOINT_AT (member|admin):(cold|warm):" + PHASES + r":(0|[1-9][0-9]{0,4})(?=\r?$)",
        text, re.MULTILINE,
    ):
        checkpoint_seconds.setdefault(f"{role}:{state}:{phase}", int(seconds))
    patterns = {
        "test-started": r"Test Case .*testPortalSignInAndSystemCallback.* started",
        "test-failed": r"Test Case .*testPortalSignInAndSystemCallback.* failed",
        "test-run-failed": r"\*\* TEST FAILED \*\*",
        "test-build-failed": r"\*\* TEST BUILD FAILED \*\*",
        "compiler-error": r"(?m)^.*\.(?:swift|m|mm|h):\d+:\d+: error:",
        "disk-space-exhausted": r"No space left on device",
        "simulator-boot-failed": r"(?:Failed to boot|Unable to boot|Data Migration Failed)",
        "runner-launch-failed": r"(?:Failed to launch|Failed to establish communication|Early unexpected exit)",
        "assertion-failed": r"XCTAssert\w* failed|XCTUnwrap failed",
        "keyboard-focus-missing": r"(?i)neither element nor any descendant has keyboard focus|does not have keyboard focus",
        "input-event-unavailable": r"(?i)failed to synthesize (?:a |the )?(?:key|event)|failed to send key event",
        # Fixed XCTest/xcodebuild wording for failures that carry no assertion.
        "execution-time-exceeded": r"(?i)exceeded execution time allowance",
        "runner-restarted": r"(?i)restarting after unexpected exit, crash, or test timeout",
        "test-crashed": r"(?i)\bcrashed with signal\b|\btest crashed\b",
        "ui-query-timeout": r"(?i)timed out while evaluating ui query|failed to get matching snapshot",
        "app-idle-timeout": r"(?i)timed out waiting for [^\r\n]{0,80}\bidle\b|failed to wait for [^\r\n]{0,80}\bidle\b",
        "test-manager-lost": r"(?i)lost connection to (?:the )?test manager|testmanagerd[^\r\n]{0,80}(?:interrupted|invalidated)",
        "test-runner-interrupted": r"(?i)the test runner hung|test runner exited|testing was interrupted|terminated due to signal",
        "accessibility-unavailable": r"(?i)timed out while (?:loading|enabling) accessibility|unable to monitor (?:event loop|animations)",
        "app-not-running": r"(?i)application [^\r\n]{0,80}\bis not running\b|failed to terminate [^\r\n]{0,80}\bapp",
    }
    categories = [name for name, pattern in patterns.items() if re.search(pattern, text)]
    lines = sorted({int(line) for line in re.findall(
        r"AccountTests\.swift:(\d{1,4})(?::\d+)?: error:", text
    )})[:20]
    states = []
    for role, state, flag in re.findall(
        r"ONESA_ACCOUNT_STATE (member|admin):(cold|warm):"
        r"(app-foreground|safari-foreground|auth-sheet-foreground|consent-continue-visible|"
        r"sign-in-enabled|sign-in-disabled|contacting-visible|service-unavailable-visible|"
        r"interrupted-visible|callback-unconfirmed-visible|invalid-account-visible|reconnect-visible|"
        r"issuer-form-context-visible|browser-text-field-visible|portal-loading-visible|portal-sign-in-visible|"
        r"portal-unavailable-visible|browser-trust-error-visible|browser-network-error-visible|"
        r"portal-protocol-error-visible|portal-proxy-unavailable-visible|portal-redirect-rejected-visible|"
        r"session-rejected-visible|cancelled-visible|invalid-start-visible|network-failure-visible|timeout-failure-visible|tls-failure-visible|"
        r"session-establish-failed-visible|session-store-failed-visible|account-timeout-visible|account-unexpected-visible|"
        r"account-heading-visible|planner-account-entry-visible|open-planner-visible|app-alert-visible|app-sheet-visible|"
        r"springboard-alert-visible|password-save-visible|dev-error-overlay-visible|"
        r"app-webview-visible|browser-webview-visible|email-field-visible)(?=\r?$)", text, re.MULTILINE
    ):
        value = f"{role}:{state}:{flag}"
        if value not in states:
            states.append(value)
    result = {"checkpoints": checkpoints, "categories": categories or ["unclassified-failure"],
              "account_test_source_lines": lines}
    if checkpoint_seconds:
        result["checkpoint_seconds"] = checkpoint_seconds
    duration = re.search(r"Test Case '-\[(?:\w{1,64}\.)?AccountTests testPortalSignInAndSystemCallback\]' "
                         r"(?:passed|failed) \((\d{1,6})(?:\.\d+)? seconds\)", text)
    if duration:
        result["test_seconds"] = int(duration.group(1))
    transport = re.findall(
        r"^ONESA_ACCOUNT_FIXTURE_TRANSPORT (member|admin):(cold|warm):"
        r"(timeout|deadline|connection|tls|cancelled|other)(?=\r?$)",
        text, re.MULTILINE,
    )
    if transport:
        result["fixture_transport_failures"] = [
            ":".join(event) for event in list(dict.fromkeys(transport))[:12]
        ]
    trust = re.findall(
        r"^ONESA_ACCOUNT_FIXTURE_TLS (member|admin):(cold|warm):"
        r"(evaluating|unexpected-challenge|rejected|verified)(?=\r?$)", text, re.MULTILINE,
    )
    if trust:
        result["fixture_trust_observations"] = [":".join(event) for event in list(dict.fromkeys(trust))[:12]]
    code_limits = {"url": (-3000, -1), "posix": (1, 255), "osstatus": (-100000, -1),
                   "cfnetwork": (-100000, 1000), "cocoa": (0, 99999), "cancellation": (0, 0), "other": (0, 0)}
    errors = []
    for role, state, source, domain, raw_code in re.findall(
        r"^ONESA_ACCOUNT_FIXTURE_ERROR (member|admin):(cold|warm):(primary|underlying):"
        r"(url|posix|osstatus|cfnetwork|cocoa|cancellation|other):(0|-?[1-9][0-9]{0,5})(?=\r?$)", text, re.MULTILINE,
    ):
        code = int(raw_code)
        low, high = code_limits[domain]
        if low <= code <= high:
            errors.append(f"{role}:{state}:{source}:{domain}:{code}")
    if errors:
        result["fixture_error_codes"] = list(dict.fromkeys(errors))[:12]
    if states:
        result["observed_states"] = states
    frames = []
    for role, state, stage, payload in re.findall(
        r"ONESA_ACCOUNT_BUTTON (member|admin):(cold|warm):(before|failure):(\{[^\r\n]{1,512}\})(?=\r?$)", text, re.MULTILINE
    ):
        try:
            value = json.loads(payload)
            coordinates = {"x", "y", "width", "height"}
            booleans = {"exists", "enabled", "hittable", "centerInWindow"}
            if (not isinstance(value, dict) or set(value) != coordinates | booleans
                    or any(type(value[k]) not in (int, float) or not math.isfinite(value[k])
                           or not -10000 <= value[k] <= 10000 for k in coordinates)
                    or value["width"] < 0 or value["height"] < 0
                    or any(type(value[k]) is not bool for k in booleans)):
                continue
            frame = {"scenario": f"{role}:{state}", "stage": stage, **value}
            if frame not in frames and len(frames) < 8:
                frames.append(frame)
        except (ValueError, TypeError):
            pass
    if frames:
        result["button_geometry"] = frames
    # Bound the retained transition history. All strings come from this fixed
    # vocabulary, not from the UI or a platform exception. A WebView count of
    # eight means eight or more; other events have smaller explicit domains.
    observations = []
    limits = {"state": 4, "consent": 1, "touch": 1, "navigation": 3,
              "query": 1, "webviews": 8, "heading": 1, "remember": 1, "cancel": 1}
    for role, state, event, owner, value in re.findall(
        r"^ONESA_ACCOUNT_UI (member|admin):(cold|warm):"
        r"(state|consent|touch|navigation|query|webviews|heading|remember|cancel):"
        r"(product|safari|authentication|springboard|none):([0-8])(?=\r?$)", text, re.MULTILINE
    ):
        number = int(value)
        if number > limits[event]:
            continue
        record = {"scenario": f"{role}:{state}", "event": event, "owner": owner, "value": number}
        if not observations or observations[-1] != record:
            observations.append(record)
        observations = observations[-64:]
    if observations:
        result["browser_observations"] = observations
    events = timeline(text)
    if events:
        result["xctest_timeline"] = events
    return result


if __name__ == "__main__":
    print(json.dumps(summarize(Path(sys.argv[1]).read_text(errors="replace"))))
