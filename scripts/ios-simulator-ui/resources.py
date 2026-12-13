"""Sample hosted-runner load and memory per phase, and wait for a quiet host before testing.

The installed iOS suite runs a simulator, Metro, the paired fixture services and an
Xcode build on one small hosted Mac. Its failures have clustered where the machine
was slowest, so each phase records its peak load, swap use, lowest free-memory
percentage and swap-out volume. No process names, paths or command output leave
the private sample file.
"""

import json
import re
import subprocess
import sys
import time
from pathlib import Path

PHASES = ("setup", "boot", "build", "metro", "settle", "test")
PAGE_BYTES = 16384


def parse_load(text):
    match = re.search(r"\{\s*([0-9]{1,4}(?:\.[0-9]+)?)\s", text)
    return float(match.group(1)) if match else None


def parse_swap_used_mb(text):
    match = re.search(r"\bused = ([0-9]{1,9}(?:\.[0-9]+)?)M\b", text)
    return float(match.group(1)) if match else None


def parse_free_percent(text):
    match = re.search(r"memory free percentage: ([0-9]{1,3})%", text)
    return int(match.group(1)) if match and int(match.group(1)) <= 100 else None


def parse_swapouts(text):
    match = re.search(r"(?m)^Swapouts:\s+([0-9]{1,15})\.?\s*$", text)
    return int(match.group(1)) if match else None


def parse_idle_percent(text):
    # `top -l 2` reports usage since an arbitrary start first; use the interval sample.
    values = re.findall(r"CPU usage: [0-9.]{1,6}% user, [0-9.]{1,6}% sys, ([0-9]{1,3}(?:\.[0-9]+)?)% idle", text)
    return float(values[-1]) if len(values) >= 2 and float(values[-1]) <= 100 else None


def _output(command, run, timeout=5):
    try:
        return run(command, capture_output=True, text=True, timeout=timeout, check=False).stdout
    except (OSError, subprocess.SubprocessError):
        return ""


def parse_cpu_seconds(value):
    """Parse ps cumulative CPU time such as 84:22.45, 1:02:03.5 or 2-01:02:03."""
    days, _, clock = value.rpartition("-")
    parts = clock.split(":")
    if not days.isdigit() and days or not 2 <= len(parts) <= 3:
        return None
    try:
        seconds = sum(float(part) * 60 ** index for index, part in enumerate(reversed(parts)))
    except ValueError:
        return None
    return seconds + int(days or 0) * 86400


def simulator_root(device, run=subprocess.run):
    """Return the pid of this simulator's launchd_sim, or None."""
    if not re.fullmatch(r"[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}", device or ""):
        return None
    marker = ("/Devices/" + device + "/data/var/run/launchd_bootstrap.plist").upper()
    rows = [line.split(None, 1) for line in _output(["ps", "-axo", "pid=,command="], run, timeout=20).splitlines()]
    roots = {row[0] for row in rows if len(row) == 2 and row[1].startswith("launchd_sim ") and marker in row[1].upper()}
    return roots.pop() if len(roots) == 1 else None


def simulator_cpu_times(root, run=subprocess.run):
    """Return {pid: CPU seconds} for the children of this launchd_sim, or None if it is gone."""
    rows = [line.split() for line in _output(["ps", "-axo", "pid=,ppid=,time="], run, timeout=20).splitlines()]
    if not any(len(row) == 3 and row[0] == root for row in rows):
        return None
    times = {}
    for row in rows:
        if len(row) == 3 and row[1] == root:
            seconds = parse_cpu_seconds(row[2])
            if seconds is not None:
                times[row[0]] = seconds
    return times


def simulator_cpu_percent(root, run=subprocess.run, sleep=time.sleep, window=5.0):
    """CPU used by the simulator's own processes over one window, as percent of one core."""
    before = simulator_cpu_times(root, run)
    if before is None:
        return None
    sleep(window)
    after = simulator_cpu_times(root, run)
    if after is None:
        return None
    # Count only processes present throughout the window; new ones are counted next time.
    used = sum(max(0.0, after[pid] - before[pid]) for pid in after.keys() & before.keys())
    return used * 100 / window


def settle(device=None, limit=480, simulator_threshold=100.0, host_threshold=60.0, window_count=3,
           run=subprocess.run, clock=time.monotonic, sleep=time.sleep):
    """Wait, within a bound, until the new simulator's first-boot work has died down.

    A freshly booted simulator starts about two hundred first-boot processes
    (posters, Photos, Spotlight, intelligence services). Locally they used 1.5-3
    cores for about four minutes, while a long-idle simulator averaged about half
    a core with short spikes. Starting the account test inside that burst on a
    3-CPU runner has stalled the first TLS connection, the system browser and
    XCTest snapshots. Settle when the simulator's own processes averaged under one
    core over the last three 5-second windows. After three consecutive failures to
    measure the simulator, use host CPU idle instead. Never fail here: the test
    keeps its own deadlines, and the published result says whether and how the
    host became quiet.
    """
    started, unmeasured, misses, samples, recent = clock(), 0, 0, 0, []
    valid = re.fullmatch(r"[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}", device or "")
    root, simulator, idle, basis = None, None, None, "simulator" if valid else "host"
    while True:
        simulator = None
        if basis == "simulator":
            root = root or simulator_root(device, run)
            simulator = simulator_cpu_percent(root, run, sleep) if root else None
            if simulator is None:
                root, misses = None, misses + 1
                if misses >= 3:
                    basis, recent = "host", []
            else:
                misses = 0
        if basis == "host":
            idle = parse_idle_percent(_output(["top", "-l", "2", "-s", "5", "-n", "0"], run, timeout=20))
        samples += 1
        value = simulator if basis == "simulator" else idle
        unmeasured = unmeasured + 1 if basis == "host" and idle is None else 0
        if value is not None:
            recent = (recent + [value])[-window_count:]
        mean = sum(recent) / len(recent) if len(recent) == window_count else None
        settled = mean is not None and (mean < simulator_threshold if basis == "simulator" else mean >= host_threshold)
        seconds = int(clock() - started)
        if settled or seconds >= limit or unmeasured >= 3:
            return {"settled": settled, "basis": basis, "seconds": min(seconds, 99999),
                    "samples": min(samples, 9999),
                    "simulatorCpuPercent": None if simulator is None else min(9999, int(simulator)),
                    "idlePercent": None if idle is None else int(idle)}
        if basis == "simulator" and simulator is None:
            sleep(5)


def take_sample(phase, run=subprocess.run):
    system = _output(["sysctl", "-n", "vm.loadavg", "vm.swapusage"], run)
    return {
        "phase": phase if phase in PHASES else "setup",
        "load1": parse_load(system),
        "swapUsedMB": parse_swap_used_mb(system),
        "freePercent": parse_free_percent(_output(["memory_pressure", "-Q"], run)),
        "swapouts": parse_swapouts(_output(["vm_stat"], run)),
    }


def sample(phase_path, output, *, interval=10.0, run=subprocess.run, sleep=time.sleep, count=None):
    taken = 0
    while count is None or taken < count:
        try:
            phase = Path(phase_path).read_text().strip()
        except OSError:
            phase = "setup"
        with open(output, "a") as samples:
            samples.write(json.dumps(take_sample(phase, run)) + "\n")
        taken += 1
        sleep(interval)


def summarize(lines):
    phases = {}
    for line in lines:
        try:
            value = json.loads(line)
        except ValueError:
            continue
        if not isinstance(value, dict) or value.get("phase") not in PHASES:
            continue
        phase = phases.setdefault(value["phase"], {"samples": 0, "load": [], "swap": [], "free": [], "swapouts": []})
        phase["samples"] += 1
        for key, name, high in (("load", "load1", 9999), ("swap", "swapUsedMB", 10**7),
                                ("free", "freePercent", 100), ("swapouts", "swapouts", 10**15)):
            number = value.get(name)
            if type(number) in (int, float) and 0 <= number <= high:
                phase[key].append(number)
    result = {}
    for name in PHASES:
        if name not in phases:
            continue
        phase = phases[name]
        entry = {"samples": min(phase["samples"], 99999)}
        if phase["load"]:
            entry["maxLoad1"] = round(max(phase["load"]), 1)
        if phase["swap"]:
            entry["maxSwapUsedMB"] = int(max(phase["swap"]))
        if phase["free"]:
            entry["minFreePercent"] = min(phase["free"])
        if len(phase["swapouts"]) > 1:
            entry["swapoutMB"] = int((max(phase["swapouts"]) - min(phase["swapouts"])) * PAGE_BYTES / 2**20)
        result[name] = entry
    return result


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "sample":
        sample(sys.argv[2], sys.argv[3])
    elif len(sys.argv) == 3 and sys.argv[1] == "settle":
        print("ONESA_IOS_UI_SETTLE " + json.dumps(settle(sys.argv[2])), flush=True)
    elif len(sys.argv) == 3 and sys.argv[1] == "summary":
        try:
            text = Path(sys.argv[2]).read_text()
        except OSError:
            text = ""
        print("ONESA_IOS_UI_RESOURCES " + json.dumps(summarize(text.splitlines())), flush=True)
    else:
        sys.exit("Usage: resources.py sample PHASE_FILE OUTPUT | settle DEVICE | summary OUTPUT")
