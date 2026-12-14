import json
import os
import tempfile
import unittest
from pathlib import Path

from scripts.ios_crash_diagnostics import summarize, summarize_report


def report(name, **body):
    return json.dumps({"name": name, "bug_type": "309"}) + "\n" + json.dumps({"procName": name, **body})


RUNNER_CRASH = report(
    "OnesaDroneSimulatorUI-Runner",
    exception={"type": "EXC_BREAKPOINT", "signal": "SIGTRAP", "codes": "private"},
    termination={"namespace": "SIGNAL", "code": 5, "indicator": "Trace/BPT trap: 5",
                 "reasons": ["private@example.test /Users/runner/private"]},
    asi={"libswiftCore.dylib": ["Fatal error: Incorrect actor executor assumption; private@example.test"]},
    faultingThread=1,
    usedImages=[{"name": "libswiftCore.dylib", "path": "/private/path"}, {"name": "OnesaDroneSimulatorUI"}],
    threads=[
        {"frames": [{"imageIndex": 0, "symbol": "other thread"}]},
        {"triggered": True, "frames": [
            {"imageIndex": 0, "symbol": "_swift_task_checkIsolatedSwift"},
            {"imageIndex": 1, "symbol": "closure #1 in AccountTests.fixtureData(for:)"},
            {"imageIndex": 1, "symbol": "https://private.invalid/?code=secret\nline"},
            {"imageIndex": 9, "symbol": "x"},
            "not a frame",
        ]},
    ],
)


class IOSCrashDiagnosticsTests(unittest.TestCase):
    def test_runner_crash_keeps_only_fixed_facts_and_code_symbols(self):
        self.assertEqual(summarize_report(RUNNER_CRASH), {
            "process": "runner", "exception": "EXC_BREAKPOINT", "signal": "SIGTRAP",
            "namespace": "SIGNAL", "code": "0x5", "messages": ["actor-isolation", "fatal-error"],
            "frames": [
                {"image": "libswiftCore.dylib", "symbol": "_swift_task_checkIsolatedSwift"},
                {"image": "OnesaDroneSimulatorUI", "symbol": "closure #1 in AccountTests.fixtureData(for:)"},
                {"image": "OnesaDroneSimulatorUI", "symbol": "unknown"},
                {"image": "unknown", "symbol": "x"},
            ],
        })
        self.assertNotIn("private", json.dumps(summarize_report(RUNNER_CRASH)))

    def test_unrelated_malformed_or_unknown_values_are_dropped(self):
        self.assertIsNone(summarize_report(report("mysqld", exception={"type": "EXC_CRASH"})))
        self.assertIsNone(summarize_report("not json\n{"))
        self.assertIsNone(summarize_report(json.dumps([]) + "\n" + json.dumps({})))
        odd = report("OnesaDrone", exception={"type": "PRIVATE", "signal": "SIGPRIVATE"},
                     termination={"namespace": "PRIVATE", "code": 7, "reasons": "watchdog"},
                     faultingThread=4, threads={"frames": []}, asi=["memory limit"])
        self.assertEqual(summarize_report(odd), {"process": "app"})
        killed = report("OnesaDrone", termination={"namespace": "FRONTBOARD", "code": -1,
                                                   "reasons": ["scene-update watchdog transgression"]})
        self.assertEqual(summarize_report(killed), {"process": "app", "namespace": "FRONTBOARD",
                                                    "messages": ["watchdog"]})

    def test_only_reports_written_since_the_test_started_are_read(self):
        with tempfile.TemporaryDirectory() as directory:
            old, new = Path(directory, "old.ips"), Path(directory, "new.ips")
            old.write_text(RUNNER_CRASH)
            new.write_text(report("SafariViewService", exception={"type": "EXC_CRASH", "signal": "SIGKILL"}))
            Path(directory, "skip.txt").write_text(RUNNER_CRASH)
            os.utime(old, (1_000, 1_000))
            os.utime(new, (3_000, 3_000))
            self.assertEqual(summarize(directory, 2_000), {"crash_reports": [
                {"process": "safari-view-service", "exception": "EXC_CRASH", "signal": "SIGKILL",
                 "written_after_seconds": 1_000},
            ]})
            self.assertEqual(summarize(Path(directory, "missing"), 0), {"crash_reports": []})

    def test_a_simulated_fault_report_is_marked_non_fatal(self):
        fault = report(
            "OnesaDrone", exception={"type": "EXC_GUARD"}, faultingThread=0,
            usedImages=[{"name": "libsystem_kernel.dylib"}, {"name": "libxpc.dylib"}],
            threads=[{"frames": [{"imageIndex": 0, "symbol": "os_fault_with_payload"},
                                 {"imageIndex": 1, "symbol": "_XPC_MISUSE_FAULT"}]}],
        )
        self.assertEqual(summarize_report(fault), {
            "process": "app", "exception": "EXC_GUARD", "non_fatal_fault": True,
            "frames": [{"image": "libsystem_kernel.dylib", "symbol": "os_fault_with_payload"},
                       {"image": "libxpc.dylib", "symbol": "_XPC_MISUSE_FAULT"}],
        })
        self.assertNotIn("non_fatal_fault", summarize_report(RUNNER_CRASH))


if __name__ == "__main__":
    unittest.main()
