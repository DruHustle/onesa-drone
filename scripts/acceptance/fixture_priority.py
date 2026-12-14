"""Keep the disposable fixture servers responsive while the device under test is busy.

On a 3-CPU hosted macOS runner, a freshly booted iOS simulator and its system
browser keep the one-minute load at 250-600. The fixture's PostgreSQL, Portal
API, Drone API and TLS proxy then waited for CPU like every other process: the
first Portal authorize took 16-23 seconds (Portal's proxy gives up at 20) and
receipt reads missed their deadlines. Those servers do little work, so they
only need to be scheduled promptly when a request arrives.

Raising them is limited to disposable GitHub-hosted runners, where passwordless
sudo is part of the image. A local run is never reniced and never asked for a
password. Each server's whole process group is raised, so PostgreSQL backends
and Node workers forked later inherit the same priority.
"""

import os
import subprocess

FIXTURE_NICE = -10


def hosted_runner(environ=None):
    environ = os.environ if environ is None else environ
    return environ.get("GITHUB_ACTIONS") == "true" and environ.get("RUNNER_ENVIRONMENT") == "github-hosted"


def prioritize(process_group, *, environ=None, run=subprocess.run):
    """Raise one fixture server's process group; return "raised", "skipped" or "refused"."""
    if type(process_group) is not int or process_group <= 1:
        raise ValueError("A fixture server's own process group is required")
    if not hosted_runner(environ):
        return "skipped"
    try:
        result = run(
            ["sudo", "-n", "renice", str(FIXTURE_NICE), "-g", str(process_group)],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            timeout=10, check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return "refused"
    return "raised" if result.returncode == 0 else "refused"
