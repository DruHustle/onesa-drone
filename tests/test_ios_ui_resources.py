import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "ios_ui_resources", Path(__file__).resolve().parents[1] / "scripts/ios-simulator-ui/resources.py"
)
resources = importlib.util.module_from_spec(spec)
spec.loader.exec_module(resources)
PHASES, sample, summarize, take_sample = resources.PHASES, resources.sample, resources.summarize, resources.take_sample
parse_load, parse_swap_used_mb = resources.parse_load, resources.parse_swap_used_mb
parse_free_percent, parse_swapouts = resources.parse_free_percent, resources.parse_swapouts
parse_idle_percent, settle = resources.parse_idle_percent, resources.settle
parse_cpu_seconds, simulator_cpu_times = resources.parse_cpu_seconds, resources.simulator_cpu_times
simulator_root = resources.simulator_root
DEVICE = "43E427B2-462A-4B9E-AC43-ECF0BBC7F661"
OTHER = "4C666289-966F-4009-9112-3F8838F994AC"


def ps_table(own_seconds, other_seconds=0.0):
    """Fake ps output in the long (pid, command) or short (pid, ppid, time) form."""
    root = f"launchd_sim /Users/ci/Library/Developer/CoreSimulator/Devices/{DEVICE}/data/var/run/launchd_bootstrap.plist"
    other = f"launchd_sim /Users/ci/Library/Developer/CoreSimulator/Devices/{OTHER}/data/var/run/launchd_bootstrap.plist"
    rows = [
        ("500", "1", "0:01.00", root),
        ("600", "1", "0:01.00", other),
        ("700", "1", "0:00.10", f"grep launchd_sim {root}"),
        ("501", "500", f"{int(own_seconds // 60)}:{own_seconds % 60:05.2f}", "/private/SpringBoard"),
        ("502", "500", "0:01.00", "/private/trustd"),
        ("601", "600", f"{int(other_seconds // 60)}:{other_seconds % 60:05.2f}", "/private/OtherSpringBoard"),
    ]

    def render(command):
        if command[2] == "pid=,command=":
            return "\n".join(f"{pid:>5} {args}" for pid, _, _, args in rows) + "\n"
        assert command[2] == "pid=,ppid=,time="
        return "\n".join(f"{pid:>5} {ppid:>5} {cpu:>10}" for pid, ppid, cpu, _ in rows) + "\n"
    return render


def top_output(idle):
    return ("Processes: 600 total\nCPU usage: 90.00% user, 9.00% sys, 1.00% idle \n"
            f"Processes: 600 total\nCPU usage: 20.00% user, 10.00% sys, {idle}% idle \n")


class Clock:
    def __init__(self):
        self.now = 0.0

    def __call__(self):
        return self.now


def top_sequence(values, clock, step=10):
    values = iter(values)

    def run(command, **_):
        assert command[0] == "top"
        clock.now += step
        value = next(values)
        return subprocess.CompletedProcess(command, 0, stdout="" if value is None else top_output(value))
    return run

SYSCTL = "{ 3.52 2.90 2.10 }\ntotal = 2048.00M  used = 1536.25M  free = 511.75M  (encrypted)\n"
PRESSURE = "The system has 7516192768 (458752 pages with a page size of 16384).\nSystem-wide memory free percentage: 12%\n"
VM_STAT = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPageouts:      10.\nSwapouts:     1024.\n"


def fake_run(outputs):
    def run(command, **_):
        return subprocess.CompletedProcess(command, 0, stdout=outputs[command[0]], stderr="private")
    return run


class ResourceSamplerTests(unittest.TestCase):
    def test_parsers_read_only_the_expected_numbers(self):
        self.assertEqual(parse_load(SYSCTL), 3.52)
        self.assertEqual(parse_swap_used_mb(SYSCTL), 1536.25)
        self.assertEqual(parse_free_percent(PRESSURE), 12)
        self.assertEqual(parse_swapouts(VM_STAT), 1024)
        for parser in (parse_load, parse_swap_used_mb, parse_free_percent, parse_swapouts):
            self.assertIsNone(parser("private unexpected output"))
        self.assertIsNone(parse_free_percent("memory free percentage: 101%"))

    def test_sample_records_phase_and_numbers_only(self):
        run = fake_run({"sysctl": SYSCTL, "memory_pressure": PRESSURE, "vm_stat": VM_STAT})
        self.assertEqual(take_sample("test", run), {
            "phase": "test", "load1": 3.52, "swapUsedMB": 1536.25, "freePercent": 12, "swapouts": 1024})
        self.assertEqual(take_sample("private-phase", run)["phase"], "setup")
        failing = fake_run({"sysctl": "", "memory_pressure": "", "vm_stat": ""})
        self.assertEqual(take_sample("build", failing), {
            "phase": "build", "load1": None, "swapUsedMB": None, "freePercent": None, "swapouts": None})

    def test_sample_loop_reads_the_current_phase(self):
        run = fake_run({"sysctl": SYSCTL, "memory_pressure": PRESSURE, "vm_stat": VM_STAT})
        with tempfile.TemporaryDirectory() as directory:
            phase, output = Path(directory) / "phase", Path(directory) / "samples.jsonl"
            phase.write_text("build\n")
            phases = iter(["boot", "test"])
            sample(phase, output, run=run, sleep=lambda _: phase.write_text(next(phases, "test")), count=3)
            recorded = [json.loads(line)["phase"] for line in output.read_text().splitlines()]
        self.assertEqual(recorded, ["build", "boot", "test"])

    def test_summary_is_bounded_per_phase(self):
        lines = [
            json.dumps({"phase": "build", "load1": 2.04, "swapUsedMB": 100.9, "freePercent": 40, "swapouts": 10}),
            json.dumps({"phase": "build", "load1": 7.96, "swapUsedMB": 900.1, "freePercent": 9, "swapouts": 6410}),
            json.dumps({"phase": "test", "load1": 5.0, "swapUsedMB": None, "freePercent": 101, "swapouts": -1}),
            json.dumps({"phase": "private", "load1": 1.0}),
            "not json",
            json.dumps(["build"]),
        ]
        self.assertEqual(summarize(lines), {
            "build": {"samples": 2, "maxLoad1": 8.0, "maxSwapUsedMB": 900, "minFreePercent": 9, "swapoutMB": 100},
            "test": {"samples": 1, "maxLoad1": 5.0},
        })
        self.assertLessEqual(set(summarize(lines)), set(PHASES))


class SettleTests(unittest.TestCase):
    def test_idle_uses_the_interval_sample_only(self):
        self.assertEqual(parse_idle_percent(top_output("72.50")), 72.5)
        self.assertIsNone(parse_idle_percent("CPU usage: 1.00% user, 1.00% sys, 98.00% idle"))
        self.assertIsNone(parse_idle_percent(top_output("100.5")))
        self.assertIsNone(parse_idle_percent("private output"))

    def test_host_fallback_uses_the_mean_of_three_samples(self):
        clock = Clock()
        # Means of the last three: 45, 55, 55, 51.67, 65.33 (settled).
        run = top_sequence(["20.00", "65.00", "50.00", "50.00", "65.00", "40.00", "91.00"], clock)
        self.assertEqual(settle(run=run, clock=clock, sleep=self.fail), {
            "settled": True, "basis": "host", "seconds": 70, "samples": 7,
            "simulatorCpuPercent": None, "idlePercent": 91})

    def test_busy_host_is_bounded_and_does_not_fail(self):
        clock = Clock()
        run = top_sequence(["10.00"] * 100, clock, step=60)
        self.assertEqual(settle(limit=480, run=run, clock=clock, sleep=self.fail), {
            "settled": False, "basis": "host", "seconds": 480, "samples": 8,
            "simulatorCpuPercent": None, "idlePercent": 10})

    def test_unmeasurable_host_stops_after_three_samples(self):
        clock = Clock()
        run = top_sequence([None, "90.00", None, None, None], clock)
        self.assertEqual(settle(run=run, clock=clock, sleep=self.fail), {
            "settled": False, "basis": "host", "seconds": 50, "samples": 5,
            "simulatorCpuPercent": None, "idlePercent": None})

    def test_cpu_time_formats(self):
        self.assertEqual(parse_cpu_seconds("84:22.45"), 5062.45)
        self.assertEqual(parse_cpu_seconds("1:02:03.5"), 3723.5)
        self.assertEqual(parse_cpu_seconds("2-01:02:03"), 176523.0)
        for value in ("", "12", "x:01", "a-01:02:03", "1:2:3:4"):
            self.assertIsNone(parse_cpu_seconds(value))

    def test_simulator_times_cover_only_this_device(self):
        def run(command, **_):
            return subprocess.CompletedProcess(command, 0, stdout=ps_table(65.5, other_seconds=900.0)(command))
        self.assertEqual(simulator_root(DEVICE.lower(), run), "500")
        self.assertEqual(simulator_cpu_times("500", run), {"501": 65.5, "502": 1.0})
        self.assertIsNone(simulator_cpu_times("999", run))
        self.assertIsNone(simulator_root("not-a-device", run))
        self.assertIsNone(simulator_root("00000000-0000-0000-0000-000000000000", run))

    def simulator_run(self, totals, clock, failures=()):
        totals, calls = iter(totals), iter(range(10000))

        def run(command, **_):
            call = next(calls)
            if command[2] == "pid=,command=" or call in failures:
                table = ps_table(0)(command) if call not in failures else ""
                return subprocess.CompletedProcess(command, 0, stdout=table)
            return subprocess.CompletedProcess(command, 0, stdout=ps_table(next(totals))(command))

        def sleep(seconds):
            clock.now += seconds
        return run, sleep

    def test_simulator_basis_waits_for_its_own_processes_to_quiet(self):
        clock = Clock()
        # Cumulative CPU at each window's start and end: windows of 200%, 200%,
        # 20%, 20%. Means of three: 140%, then 80% (settled after four windows).
        run, sleep = self.simulator_run([0, 10, 10, 20, 20, 21, 21, 22], clock)
        self.assertEqual(settle(DEVICE, run=run, clock=clock, sleep=sleep), {
            "settled": True, "basis": "simulator", "seconds": 20, "samples": 4,
            "simulatorCpuPercent": 20, "idlePercent": None})

    def test_short_simulator_spikes_do_not_prevent_settling(self):
        clock = Clock()
        # Windows: 30%, 150%, 40% -> mean 73%, as on a long-idle simulator.
        run, sleep = self.simulator_run([0, 1.5, 1.5, 9.0, 9.0, 11.0], clock)
        result = settle(DEVICE, run=run, clock=clock, sleep=sleep)
        self.assertEqual((result["settled"], result["samples"], result["simulatorCpuPercent"]), (True, 3, 40))

    def test_one_missed_measurement_keeps_the_simulator_basis(self):
        clock = Clock()
        # Call 2 (the first window's end) returns nothing; the root is resolved again.
        run, sleep = self.simulator_run([0, 1, 1, 2, 2, 3, 3], clock, failures={2})
        result = settle(DEVICE, run=run, clock=clock, sleep=sleep)
        self.assertEqual((result["settled"], result["basis"], result["samples"]), (True, "simulator", 4))

    def test_simulator_that_disappears_falls_back_to_host(self):
        clock = Clock()

        def run(command, **_):
            if command[0] == "top":
                clock.now += 10
                return subprocess.CompletedProcess(command, 0, stdout=top_output("90.00"))
            return subprocess.CompletedProcess(command, 0, stdout="")

        def sleep(seconds):
            clock.now += seconds
        result = settle(DEVICE, run=run, clock=clock, sleep=sleep)
        self.assertEqual((result["settled"], result["basis"], result["samples"]), (True, "host", 5))


if __name__ == "__main__":
    unittest.main()
