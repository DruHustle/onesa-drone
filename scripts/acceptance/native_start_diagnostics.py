"""Privacy-preserving transport counters for the disposable installed fixture."""

import json
from pathlib import Path


def read_service_start_failure(path):
    """Classify a failed fixture startup without publishing local logs or credentials."""
    try:
        with Path(path).open("rb") as source:
            end = source.seek(0, 2)
            source.seek(max(0, end - 16_384))
            tail = source.read(16_384)
    except OSError:
        return "unavailable"

    if b"address already in use" in tail.lower():
        return "address-in-use"
    if b"certificate verify failed" in tail.lower():
        return "tls-verification"
    if b"psycopg.OperationalError:" in tail or b"sqlalchemy.exc.OperationalError:" in tail:
        return "database-connection"
    if b"ModuleNotFoundError:" in tail or b"ImportError:" in tail:
        return "dependency-import"
    if b"Application startup failed" in tail:
        return "application-startup"
    return "unclassified"


def read_start_diagnostics(path):
    """Only bounded counters from the disposable native start route may leave it."""
    keys = {"attempts", "responses200", "responsesOther2xx", "responses3xx",
            "responses4xx", "responses5xx", "responsesOther", "proxyErrors"}
    return _read_transport_counters(path, keys)


def read_portal_browser_diagnostics(path):
    """Only fixed stages from the disposable Portal browser may leave their receipt.

    Authorize responses that do not redirect are split by status class, and the
    slowest authorize answer is kept in whole seconds (at most 999).
    """
    keys = {"tlsErrors", "closedResponses", "authorizeRequests", "authorizeRedirects",
            "authorize2xx", "authorize4xx", "authorize5xx", "authorizeOther", "authorizeMaxSeconds",
            "signInPageRequests", "signInPage200", "accountScriptRequests", "accountScript200",
            "accountConfigRequests", "accountConfig200", "interactionRequests", "interaction200"}
    return _read_transport_counters(path, keys, version=2)


def _read_transport_counters(path, keys, version=1):
    try:
        with Path(path).open("rb") as source:
            raw = source.read(1025)
        if len(raw) > 1024:
            raise ValueError("oversized")
        value = json.loads(raw)
        if (not isinstance(value, dict) or set(value) != keys | {"version"}
                or type(value["version"]) is not int or value["version"] != version
                or any(type(value[key]) is not int or not 0 <= value[key] <= 999 for key in keys)):
            raise ValueError("shape")
        return {"status": "recorded", **value}
    except FileNotFoundError:
        return {"status": "not-recorded"}
    except (OSError, ValueError, TypeError):
        return {"status": "invalid-diagnostics"}

