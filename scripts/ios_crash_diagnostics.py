"""Reduce crash reports written during a failed simulator UI test to fixed, bounded facts.

XCTest only says that its runner restarted "after unexpected exit, crash, or test
timeout". A crash leaves a report on the host; a kill usually leaves none. Publish
which UI-test process crashed and how, using only allowlisted names, integer codes
and code symbols. Never publish paths, messages, register state or process arguments.
"""

import json
import re
import sys
from pathlib import Path

PROCESSES = (
    ("runner", r"OnesaDroneSimulatorUI-Runner"),
    ("app", r"OnesaDrone"),
    ("safari", r"MobileSafari"),
    ("safari-view-service", r"SafariViewService"),
    ("webkit", r"com\.apple\.WebKit\.[A-Za-z]{1,40}"),
    ("springboard", r"SpringBoard"),
    ("testmanagerd", r"testmanagerd"),
    ("accessibility", r"AccessibilityUIServer|axauditd"),
)
EXCEPTIONS = {"EXC_BAD_ACCESS", "EXC_BREAKPOINT", "EXC_CRASH", "EXC_GUARD", "EXC_RESOURCE",
              "EXC_BAD_INSTRUCTION", "EXC_ARITHMETIC"}
SIGNALS = {"SIGKILL", "SIGABRT", "SIGTRAP", "SIGSEGV", "SIGBUS", "SIGILL", "SIGTERM"}
NAMESPACES = {"SIGNAL", "FRONTBOARD", "SPRINGBOARD", "RUNNINGBOARD", "WATCHDOG", "JETSAM",
              "DYLD", "CODESIGNING", "LIBSYSTEM", "OBJC", "XCTEST"}
# Fixed categories for the platform's own crash text; the text itself is never kept.
MESSAGES = (
    ("continuation-misuse", r"(?i)continuation misuse"),
    ("unexpected-nil", r"(?i)unexpectedly found nil"),
    ("actor-isolation", r"(?i)incorrect actor executor|block was expected to execute on queue"),
    ("fatal-error", r"(?i)fatal error"),
    ("uncaught-exception", r"(?i)uncaught exception"),
    ("watchdog", r"(?i)watchdog|8badf00d|scene-(?:update|create)"),
    ("memory-limit", r"(?i)memory limit|jetsam|per-process-limit"),
)
SYMBOL = re.compile(r"[A-Za-z0-9_$.:<>()\[\]#, +*&?!=~-]{1,160}")
IMAGE = re.compile(r"[A-Za-z0-9_.+-]{1,80}")


def summarize_report(text):
    header, _, body = text.partition("\n")
    try:
        meta, report = json.loads(header), json.loads(body)
    except ValueError:
        return None
    if not isinstance(meta, dict) or not isinstance(report, dict):
        return None
    name = str(report.get("procName") or meta.get("name") or "")
    process = next((label for label, pattern in PROCESSES if re.fullmatch(pattern, name)), None)
    if process is None:
        return None
    result = {"process": process}
    exception = report.get("exception") if isinstance(report.get("exception"), dict) else {}
    if exception.get("type") in EXCEPTIONS:
        result["exception"] = exception["type"]
    if exception.get("signal") in SIGNALS:
        result["signal"] = exception["signal"]
    termination = report.get("termination") if isinstance(report.get("termination"), dict) else {}
    if termination.get("namespace") in NAMESPACES:
        result["namespace"] = termination["namespace"]
        code = termination.get("code")
        if type(code) is int and 0 <= code <= 0xFFFFFFFFFFFFFFFF:
            result["code"] = hex(code)
    texts = [str(termination.get("indicator", ""))]
    reasons = termination.get("reasons")
    texts += [reason for reason in reasons if isinstance(reason, str)] if isinstance(reasons, list) else []
    asi = report.get("asi") if isinstance(report.get("asi"), dict) else {}
    texts += [str(line) for lines in asi.values() if isinstance(lines, list) for line in lines]
    messages = [label for label, pattern in MESSAGES if any(re.search(pattern, text) for text in texts)]
    if messages:
        result["messages"] = messages
    images = report.get("usedImages") if isinstance(report.get("usedImages"), list) else []
    threads = report.get("threads") if isinstance(report.get("threads"), list) else []
    index = report.get("faultingThread")
    thread = threads[index] if type(index) is int and 0 <= index < len(threads) else None
    raw_frames = thread.get("frames") if isinstance(thread, dict) else None
    frames = []
    for frame in raw_frames[:12] if isinstance(raw_frames, list) else []:
        if not isinstance(frame, dict):
            continue
        image_index = frame.get("imageIndex")
        image = images[image_index].get("name", "") if (
            type(image_index) is int and 0 <= image_index < len(images) and isinstance(images[image_index], dict)
        ) else ""
        symbol = str(frame.get("symbol", ""))
        frames.append({
            "image": image if IMAGE.fullmatch(str(image)) else "unknown",
            "symbol": symbol if SYMBOL.fullmatch(symbol) else "unknown",
        })
    if frames:
        result["frames"] = frames
    # os_fault_with_payload writes a simulated report and lets the process run on.
    # Mark it, so a recorded fault is not mistaken for the process ending.
    if frames and frames[0]["symbol"] == "os_fault_with_payload":
        result["non_fatal_fault"] = True
    return result


def summarize(directory, since):
    reports = []
    for path in sorted(Path(directory).glob("*.ips")):
        try:
            written = path.stat().st_mtime
            if written < since:
                continue
            summary = summarize_report(path.read_text(errors="replace"))
        except OSError:
            continue
        if summary and since > 0:
            # Whole seconds after the test started, to line a report up with the
            # account checkpoints' own timings.
            summary["written_after_seconds"] = min(99_999, int(written - since))
        if summary and summary not in reports:
            reports.append(summary)
    return {"crash_reports": reports[:4]}


if __name__ == "__main__":
    reference = Path(sys.argv[2]).stat().st_mtime if len(sys.argv) > 2 and Path(sys.argv[2]).exists() else 0
    print("ONESA_IOS_UI_CRASH_REPORTS " + json.dumps(summarize(sys.argv[1], reference)))
