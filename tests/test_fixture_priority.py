import subprocess
import unittest

from scripts.acceptance.fixture_priority import FIXTURE_NICE, hosted_runner, prioritize

HOSTED = {"GITHUB_ACTIONS": "true", "RUNNER_ENVIRONMENT": "github-hosted"}


class Recorder:
    def __init__(self, returncode=0, error=None):
        self.calls, self.returncode, self.error = [], returncode, error

    def __call__(self, args, **kwargs):
        self.calls.append((args, kwargs))
        if self.error:
            raise self.error
        return subprocess.CompletedProcess(args, self.returncode)


class FixturePriorityTests(unittest.TestCase):
    def test_only_disposable_hosted_runners_qualify(self):
        self.assertTrue(hosted_runner(HOSTED))
        self.assertFalse(hosted_runner({}))
        self.assertFalse(hosted_runner({"GITHUB_ACTIONS": "true", "RUNNER_ENVIRONMENT": "self-hosted"}))
        self.assertFalse(hosted_runner({"RUNNER_ENVIRONMENT": "github-hosted"}))

    def test_local_runs_never_call_sudo(self):
        run = Recorder()
        self.assertEqual(prioritize(4321, environ={}, run=run), "skipped")
        self.assertEqual(run.calls, [])

    def test_hosted_run_raises_the_whole_process_group_without_a_prompt(self):
        run = Recorder()
        self.assertEqual(prioritize(4321, environ=HOSTED, run=run), "raised")
        [(args, kwargs)] = run.calls
        self.assertEqual(args, ["sudo", "-n", "renice", str(FIXTURE_NICE), "-g", "4321"])
        self.assertLess(FIXTURE_NICE, 0)
        self.assertIs(kwargs["stdin"], subprocess.DEVNULL)
        self.assertFalse(kwargs["check"])
        self.assertLessEqual(kwargs["timeout"], 10)

    def test_a_refusal_never_fails_the_run(self):
        self.assertEqual(prioritize(4321, environ=HOSTED, run=Recorder(returncode=1)), "refused")
        self.assertEqual(prioritize(4321, environ=HOSTED, run=Recorder(error=OSError())), "refused")
        timeout = subprocess.TimeoutExpired(["sudo"], 10)
        self.assertEqual(prioritize(4321, environ=HOSTED, run=Recorder(error=timeout)), "refused")

    def test_rejects_anything_but_a_real_process_group(self):
        for value in (0, 1, -5, "4321", 4321.0, True, None):
            with self.subTest(value=value), self.assertRaises(ValueError):
                prioritize(value, environ=HOSTED, run=Recorder())


if __name__ == "__main__":
    unittest.main()
