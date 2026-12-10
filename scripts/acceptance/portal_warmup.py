"""Warm the disposable Portal identity route before an installed app signs in.

On hosted macOS runners the first identity request of a run has been slow or
failed to redirect while every later one succeeded. One bounded host-side
request through the same TLS proxy, Portal API route, rate-limit database write
and OIDC provider takes that first-request cost before the app starts, and fails
early with a clear reason if Portal cannot answer at all. Only status codes and
whole seconds are reported.
"""

import json
import time


def warm_portal_identity(fetch, *, attempts=3, pause=2.0, clock=time.monotonic, sleep=time.sleep):
    """Request the issuer's public key set until it answers or the attempts run out.

    ``fetch()`` returns ``(status, body)`` or raises ``OSError``. The result holds
    whether a valid key set arrived and one ``{"status", "seconds"}`` entry per
    attempt, where status is an HTTP code or ``"error"`` for a transport failure.
    """
    observed = []
    for attempt in range(attempts):
        if attempt:
            sleep(pause)
        started = clock()
        try:
            status, body = fetch()
        except OSError:
            status, body = "error", b""
        seconds = min(999, max(0, int(clock() - started + 0.999)))
        observed.append({"status": status if isinstance(status, int) and 100 <= status <= 599 else "error",
                         "seconds": seconds})
        if status == 200 and _public_key_set(body):
            return {"answered": True, "attempts": observed}
    return {"answered": False, "attempts": observed}


def _public_key_set(body):
    try:
        value = json.loads(body)
    except (TypeError, ValueError):
        return False
    keys = value.get("keys") if isinstance(value, dict) else None
    # A public JWKS never carries the private RSA exponent.
    return (isinstance(keys, list) and bool(keys)
            and all(isinstance(key, dict) and "d" not in key for key in keys))


def page_receipt_count(status, body):
    """Return the fixture's (served sign-in forms, native code exchanges), or ``None`` if invalid.

    The installed iOS test polls this receipt instead of WebKit's accessibility
    tree while the system browser loads Portal or silently returns to the app.
    Accept only the exact bounded shape.
    """
    if status != 200:
        return None
    try:
        value = json.loads(body)
    except (TypeError, ValueError):
        return None
    if not isinstance(value, dict) or set(value) != {"interactions", "exchanges"}:
        return None
    counts = (value["interactions"], value["exchanges"])
    return counts if all(type(count) is int and 0 <= count <= 999 for count in counts) else None
