import json
import unittest

from scripts.acceptance.portal_warmup import page_receipt_count, warm_portal_identity

PUBLIC_KEYS = json.dumps({"keys": [{"kty": "RSA", "kid": "synthetic", "n": "AQAB", "e": "AQAB"}]}).encode()


class FakeClock:
    def __init__(self, durations):
        self.now = 0.0
        self.durations = list(durations)

    def __call__(self):
        return self.now


def run(responses, durations, attempts=3):
    clock = FakeClock(durations)
    pauses = []
    calls = iter(responses)

    def fetch():
        clock.now += clock.durations.pop(0)
        response = next(calls)
        if isinstance(response, Exception):
            raise response
        return response

    result = warm_portal_identity(fetch, attempts=attempts, clock=clock, sleep=pauses.append)
    return result, pauses


class PortalWarmupTests(unittest.TestCase):
    def test_first_answer_ends_the_warmup(self):
        result, pauses = run([(200, PUBLIC_KEYS)], [0.4])
        self.assertEqual(result, {"answered": True, "attempts": [{"status": 200, "seconds": 1}]})
        self.assertEqual(pauses, [])

    def test_slow_first_request_is_recorded_then_retried(self):
        # The proxy gives up on Portal after 20 s; the next request finds it warm.
        result, pauses = run([(503, b""), (200, PUBLIC_KEYS)], [20.2, 0.3])
        self.assertEqual(result, {"answered": True, "attempts": [
            {"status": 503, "seconds": 21}, {"status": 200, "seconds": 1}]})
        self.assertEqual(pauses, [2.0])

    def test_transport_errors_and_invalid_bodies_never_count_as_answers(self):
        private = (200, json.dumps({"keys": [{"kty": "RSA", "d": "private-exponent"}]}).encode())
        result, pauses = run([OSError("refused"), (200, b"<html>"), private], [0, 1, 2])
        self.assertFalse(result["answered"])
        self.assertEqual(result["attempts"], [
            {"status": "error", "seconds": 0}, {"status": 200, "seconds": 1}, {"status": 200, "seconds": 2}])
        self.assertEqual(pauses, [2.0, 2.0])
        self.assertNotIn("private", json.dumps(result))

    def test_only_status_codes_and_bounded_seconds_are_reported(self):
        result, _ = run([(999, b"{}"), ("private", b"{}"), (404, b"")], [5000, 0, 0])
        self.assertEqual(result["attempts"], [
            {"status": "error", "seconds": 999}, {"status": "error", "seconds": 0}, {"status": 404, "seconds": 0}])
        self.assertEqual(set(result), {"answered", "attempts"})
        for attempt in result["attempts"]:
            self.assertEqual(set(attempt), {"status", "seconds"})
            self.assertTrue(attempt["status"] == "error" or 100 <= attempt["status"] <= 599)
            self.assertTrue(0 <= attempt["seconds"] <= 999)


class PageReceiptTests(unittest.TestCase):
    def test_exact_bounded_counts_are_accepted(self):
        self.assertEqual(page_receipt_count(200, b'{"interactions": 0, "exchanges": 0}'), (0, 0))
        self.assertEqual(page_receipt_count(200, b'{"exchanges": 999, "interactions": 7}'), (7, 999))

    def test_refused_malformed_or_widened_receipts_are_rejected(self):
        for status, body in [
            (404, b'{"interactions": 0, "exchanges": 0}'),
            (200, b""),
            (200, b"not json"),
            (200, b"[0, 0]"),
            (200, b'{"interactions": 0}'),
            (200, b'{"exchanges": 0}'),
            (200, b'{"interactions": -1, "exchanges": 0}'),
            (200, b'{"interactions": 0, "exchanges": 1000}'),
            (200, b'{"interactions": 1.0, "exchanges": 0}'),
            (200, b'{"interactions": 0, "exchanges": true}'),
            (200, b'{"interactions": "1", "exchanges": 0}'),
            (200, b'{"interactions": 1, "exchanges": 0, "uid": "private"}'),
            (200, b"{}"),
        ]:
            with self.subTest(status=status, body=body):
                self.assertIsNone(page_receipt_count(status, body))


if __name__ == "__main__":
    unittest.main()
