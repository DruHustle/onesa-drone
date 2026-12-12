"""Pinned owner-installed Drone component runner. Not an HTTP deployment service."""

import base64
import hashlib
import http.cookiejar
import json
import os
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin
import re
import shutil
import sqlite3
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from uuid import UUID

# The owner invokes this pinned file with Python isolated mode. Only its own
# installed directory may supply the reviewed sibling helper.
sys.path.insert(0, str(Path(__file__).resolve().parent))
if __name__ == "__main__":
    sys.modules["oracle_drone"] = sys.modules[__name__]
import oracle_drone_identity as shared_identity

PLAN = Path("/etc/onesa/oracle-drone-release.json")
CONTEXT_OPENSSL = Path("/usr/bin/openssl")
CANONICAL_PLAN = Path("/etc/onesa/oracle-drone-canonical-release.json")
CANONICAL_REPOSITORY = "DruHustle/onesa-ug"
CANONICAL_REPOSITORY_ID = 1444746154
CANONICAL_INSTALL_PARENT = Path("/usr/local/lib/onesa-release")
ORIGINS = {
    "staging": ("https://drone-staging.onesa.eu", "https://drone-api-staging.onesa.eu", 18541),
    "production": ("https://drone.onesa.eu", "https://drone-api.onesa.eu", 18540),
}
CHECKS = {
    "staging": {
        "source_build_image_identity",
        "configuration_and_isolation",
        "authentication_and_authorization",
        "persistence",
        "affected_workflows",
        "schema_and_migrations",
        "rollback_readiness",
        "security_and_contracts",
    },
    "operations": {
        "backup_restore",
        "monitoring_and_capacity",
        "privacy_publication_controls",
        "preservation_baseline",
        "rollback_readiness",
    },
    "deploy": {
        "exact_authorized_artifact",
        "configuration_preserved",
        "independent_components_preserved",
        "provider_receipt",
    },
    "production": {
        "source_build_image_identity",
        "health_readiness",
        "authentication_and_authorization",
        "affected_workflows",
        "persistence_preserved",
        "independent_components_preserved",
        "configuration_preserved",
        "no_unapproved_processing_or_actuation",
    },
}


def require(value, reason):
    if not value:
        raise ValueError(reason)


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def digest(path):
    h = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def private(path, directory=False):
    path = Path(path)
    s = path.lstat()
    public_certificate = path.suffix == ".crt"
    database_key = path.name == "server.key"
    require(
        not any(p.is_symlink() for p in [path, *path.parents])
        and s.st_uid in ({0, 70} if database_key else {0})
        and (s.st_mode & 0o022 == 0 if public_certificate else s.st_mode & 0o077 == 0),
        "Root-private custody required",
    )
    require(stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode), "Custody type differs")
    require(
        all(p.stat().st_uid == 0 and p.stat().st_mode & 0o022 == 0 for p in path.parents),
        "Custody ancestor changed",
    )
    return path


def write(path, value):
    with os.fdopen(
        os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), "wb"
    ) as stream:
        stream.write(value if isinstance(value, bytes) else canonical(value))
        stream.flush()
        os.fsync(stream.fileno())


DRONE_SOURCE_FIELDS = {
    "schema_version",
    "repository",
    "repository_id",
    "product",
    "source_path",
    "candidate_commit",
    "source_tree",
    "product_source_tree",
    "branch",
}
DRONE_COMPONENTS = {"backend", "frontend"}
DRONE_INSTALL_FILES = {
    "oracle_owner.py", "oracle_install.py", "runners/oracle_drone.py",
    "runners/oracle_drone_identity.py", "runners/oracle_drone_rollback.py",
    "runners/oracle_drone_rollback_containers.py", "runners/oracle_drone_identity_browser.mjs",
    "runners/probe_policy.mjs", "runners/hosted_probe.mjs", "runners/vercel_transport_guard.cjs",
}


def source_binding(value):
    require(
        isinstance(value, dict) and DRONE_SOURCE_FIELDS <= set(value),
        "Complete canonical Drone source identity required",
    )
    source = {key: value[key] for key in DRONE_SOURCE_FIELDS}
    require(
        type(source["schema_version"]) is int
        and source["schema_version"] == 2
        and source["repository"] == CANONICAL_REPOSITORY
        and type(source["repository_id"]) is int
        and source["repository_id"] == CANONICAL_REPOSITORY_ID
        and source["product"] == "drone"
        and source["source_path"] == "onesa-drone"
        and source["branch"] == "main"
        and value.get("component", "backend") in DRONE_COMPONENTS
        and all(
            isinstance(source[key], str) and re.fullmatch(r"[a-f0-9]{40}", source[key])
            for key in ("candidate_commit", "source_tree", "product_source_tree")
        ),
        "Canonical exact-main Drone application scope refused",
    )
    return source


def component_scope(binding):
    if binding.get("repository") == CANONICAL_REPOSITORY:
        source_binding(binding)
        return CANONICAL_REPOSITORY + ":drone:" + binding["component"]
    return binding["repository"] + ":" + binding["component"]


def source_inventory(path, binding):
    """Reconstruct the product Git tree from data without extracting or running it."""
    source = source_binding(binding)
    path = Path(path)
    require(0 < path.stat().st_size <= 128 * 1024 * 1024, "Bounded product archive required")
    nodes, files, seen = {}, {}, set()
    total = 0
    with tarfile.open(path, "r:") as archive:
        for index, member in enumerate(archive):
            name = member.name
            parts = name.rstrip("/").split("/")
            require(index < 20000 and isinstance(name, str) and len(name) <= 1024
                    and not name.startswith("/") and "\\" not in name
                    and all(part not in {"", ".", ".."} for part in parts)
                    and (member.isfile() or member.isdir()), "Product archive type/path refused")
            normalized = "/".join(parts)
            require(normalized not in seen, "Duplicate product archive path")
            seen.add(normalized)
            node = nodes
            for part in parts[:-1]:
                node = node.setdefault(part, {})
                require(isinstance(node, dict), "Product archive directory alias")
            if member.isdir():
                require(isinstance(node.setdefault(parts[-1], {}), dict), "Product archive directory alias")
                continue
            total += member.size
            require(0 <= member.size <= 32 * 1024 * 1024 and total <= 128 * 1024 * 1024,
                    "Product archive content bound")
            stream = archive.extractfile(member)
            require(stream is not None, "Product archive member unavailable")
            data = stream.read(member.size + 1)
            require(len(data) == member.size and parts[-1] not in node, "Product archive member differs")
            node[parts[-1]] = (b"100755" if member.mode & 0o111 else b"100644",
                              hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).digest())
            files[normalized] = hashlib.sha256(data).hexdigest()

    def tree(node):
        value = b""
        for name, entry in sorted(node.items(), key=lambda item: (item[0] + ("/" if isinstance(item[1], dict) else "")).encode()):
            mode, identity = (b"40000", tree(entry)) if isinstance(entry, dict) else entry
            value += mode + b" " + name.encode() + b"\0" + identity
        return hashlib.sha1(b"tree " + str(len(value)).encode() + b"\0" + value).digest()

    require(tree(nodes).hex() == source["product_source_tree"], "Archive differs from exact product Git tree")
    require({"backend/app/main.py", "scripts/release/oracle_owner.py", "scripts/release/oracle_drone.py"} <= set(files),
            "Complete Drone product source required")
    return files


def canonical_custody(plan, binding, policy, verifier):
    source = source_binding(binding)
    root = CANONICAL_INSTALL_PARENT / ("drone-canonical-" + source["source_tree"])
    require(verifier == root / "oracle_owner.py" and Path(__file__).resolve() == root / "runners/oracle_drone.py",
            "Canonical Drone immutable installation path differs")
    tool = policy.get("toolchain", {})
    require(type(policy.get("schema_version")) is int and policy["schema_version"] == 2
            and isinstance(tool, dict)
            and set(tool) == {"source_binding", "source_commit", "source_tree", "source_sha256", "source_archives", "files"}
            and tool.get("source_binding") == source and tool.get("source_commit") == source["candidate_commit"]
            and tool.get("source_tree") == source["source_tree"]
            and tool.get("source_sha256") == binding["source_sha256"],
            "Canonical Drone commissioned toolchain differs")
    files = tool["files"]
    require(isinstance(files, dict) and set(files) == DRONE_INSTALL_FILES
            and all(isinstance(pin, str) and re.fullmatch(r"[a-f0-9]{64}", pin) for pin in files.values())
            and plan["tool_sha256"] == {str(root / name): pin for name, pin in files.items()},
            "Canonical Drone complete helper custody required")
    require(plan.get("transport_guard") == str(root / "runners/vercel_transport_guard.cjs"),
            "Canonical Drone selected transport guard differs from immutable installation")
    for name, pin in files.items():
        require(digest(private(root / name)) == pin, "Canonical Drone immutable helper changed")
    names = {CANONICAL_REPOSITORY + ":drone:" + component for component in DRONE_COMPONENTS}
    require(set(policy.get("components", {})) == names
            and all(type(profile.get("qualification_attempt_limit")) is int
                    and profile["qualification_attempt_limit"] == 1 for profile in policy["components"].values()),
            "Canonical Drone paired one-context policy required")
    archives = tool["source_archives"]
    require(isinstance(archives, dict) and set(archives) == {
        "drone-runtime-onesa-drone-backend", "drone-runtime-onesa-drone-frontend",
    }, "Canonical Drone CI archive set differs")
    for name, pin in archives.items():
        path = private(root / "source-artifacts" / (name + ".zip"))
        require(isinstance(pin, str) and re.fullmatch(r"[a-f0-9]{64}", pin)
                and 0 < path.stat().st_size <= 24 * 1024 and digest(path) == pin,
                "Canonical Drone CI archive changed")
    inventory = source_inventory(private(plan["source_archive"]), binding)
    require(all(inventory.get("scripts/release/" + Path(name).name) == pin for name, pin in files.items()),
            "Canonical Drone runner bytes differ from product source")


def validate_plan(plan, binding):
    require(
        binding.get("repository") in {"DruHustle/onesa-drone", CANONICAL_REPOSITORY}
        and binding.get("component") in {"backend", "frontend"},
        "Foreign component",
    )
    require(plan["bindings"].get(binding["component"]) == binding, "Changed source/artifact binding")
    if binding["repository"] == CANONICAL_REPOSITORY:
        source = source_binding(binding)
        require(plan.get("source_binding") == source and set(plan["bindings"]) == DRONE_COMPONENTS
                and all(value.get("component") == component and source_binding(value) == source
                        and value.get("target_environment") == "production"
                        for component, value in plan["bindings"].items()),
                "Canonical Drone paired application source required")
    require(
        binding["target_environment"] == "production"
        and re.fullmatch(r"[a-f0-9]{40}", binding["candidate_commit"]),
        "Qualified production source required",
    )
    backend_manifest = private(plan["build_manifests"]["backend"])
    identities = json.loads(backend_manifest.read_text())["runtime_image_ids"]
    images = {plan[k] for k in ["api_image", "database_image", "probe_image"]}
    require(
        set(plan["runtime_images"]) == set(identities) == images,
        "Complete portable/runtime image mapping required",
    )
    require(
        all(
            re.fullmatch(r"sha256:[a-f0-9]{64}", identities[image])
            and plan["runtime_images"][image] in {image, identities[image]}
            for image in images
        ),
        "Runtime image is not the scanned native artifact",
    )
    for slot, (origin, api, port) in ORIGINS.items():
        config = plan["slots"][slot]
        require(
            (config["origin"], config["api_origin"], config["port"]) == (origin, api, port),
            "Slot routing mismatch",
        )
        require(config["project"] == "onesa-drone-oracle-" + slot, "Foreign Compose project")
        hashes = {
            name: shared_identity.credential_pin(name)
            if plan.get("qualification_profile") == shared_identity.PROFILE and name == config["fixture_file"]
            else digest(private(name))
            for name in config["configuration_sha256"]
        }
        if config.get("protection_bypass_file"):
            require(
                config["protection_bypass_file"] in hashes, "Automation access is not configuration-bound"
            )
        require(str(backend_manifest) in hashes, "Native image identities are not configuration-bound")
        control = json.loads(private(config["initialization_file"]).read_text())
        require(
            config["initialization_file"] in hashes
            and control
            == {
                "provision_database": config["provision_database"],
                "previous_image": config["previous_image"],
            }
            and type(control["provision_database"]) is bool
            and (
                control["previous_image"] is None
                if control["provision_database"]
                else bool(re.fullmatch(r"sha256:[a-f0-9]{64}", control["previous_image"] or ""))
            ),
            "Initialization or preservation policy is not bound",
        )
        require(hashes == config["configuration_sha256"], "Private configuration changed")
        require(
            hashlib.sha256(canonical(hashes)).hexdigest() == binding["configuration_sha256"][slot],
            "Configuration is not evidence-bound",
        )
    require(
        plan["slots"]["staging"]["configuration_sha256"]
        != plan["slots"]["production"]["configuration_sha256"],
        "Slot isolation required",
    )
    require(digest(private(plan["source_archive"])) == binding["source_sha256"], "Source archive changed")
    if binding["repository"] == CANONICAL_REPOSITORY:
        source_inventory(private(plan["source_archive"]), binding)
    require(
        digest(private(plan["build_manifests"][binding["component"]])) == binding["build_sha256"],
        "Native build identity changed",
    )
    native = json.loads(Path(plan["build_manifests"][binding["component"]]).read_text())
    require(
        native["source_commit"] == binding["candidate_commit"]
        and native["source_tree"] == binding["source_tree"],
        "Build belongs to another source",
    )
    if binding["repository"] == CANONICAL_REPOSITORY:
        require(native.get("repository") == CANONICAL_REPOSITORY
                and native.get("source_path") == "onesa-drone"
                and native.get("product_source_tree") == binding["product_source_tree"]
                and native.get("verification_only") is True and native.get("release_authorized") is False
                and native.get("mode") == "simulation" and native.get("component") == binding["component"],
                "Canonical native build provenance differs")
    if binding["component"] == "backend":
        require(
            native["image_id"] == plan["api_image"] and native["architecture"] == "arm64",
            "Wrong native runtime",
        )
    expected = (
        plan["api_image"]
        if binding["component"] == "backend"
        else "sha256:" + digest(Path(plan["slots"]["production"]["frontend_artifact"]) / "release.json")
    )
    require(binding["artifact_digest"] == expected, "Artifact differs from owner binding")
    for image in [plan["api_image"], plan["database_image"], plan["probe_image"]]:
        evidence = plan["security_reports"][image]
        require(digest(private(evidence["path"])) == evidence["sha256"], "Security evidence changed")
        report = json.loads(Path(evidence["path"]).read_text())
        require(report.get("Metadata", {}).get("ImageID") == image, "Scan belongs to a different image")
        require(
            report.get("Results")
            and all(
                not r.get("Secrets")
                and all(
                    v.get("Severity") not in {"HIGH", "CRITICAL"}
                    for v in r.get("Vulnerabilities") or []
                )
                for r in report["Results"]
            ),
            "Runtime security gate failed",
        )
        created = datetime.fromisoformat(report["CreatedAt"].replace("Z", "+00:00"))
        require(0 <= time.time() - created.timestamp() < 24 * 3600, "Runtime security evidence expired")
    for path, expected in plan["tool_sha256"].items():
        require(digest(private(path)) == expected, "Installed tool changed")
    require(
        plan["physical_authority"] is False and plan["synthetic_data_only"] is True,
        "Simulation-only release scope required",
    )
    shared_identity.source_profile(plan, binding)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


# The SPA fallback can return a 200 HTML document for a missing favicon.
# Check the shell as a browser resolves it on both a root and a nested route.
FAVICON_TYPES = {
    "favicon.ico": {"image/x-icon", "image/vnd.microsoft.icon"},
    "favicon.png": {"image/png"},
    "favicon.svg": {"image/svg+xml"},
    "apple-touch-icon.png": {"image/png"},
}


class IconLinks(HTMLParser):
    def __init__(self):
        super().__init__()
        self.in_head = False
        self.base = None
        self.links = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "head":
            self.in_head = True
        if not self.in_head or not attrs.get("href"):
            return
        if tag == "base" and self.base is None:
            self.base = attrs["href"]
        if tag == "link":
            for rel in (attrs.get("rel") or "").lower().split():
                if rel in {"icon", "apple-touch-icon"}:
                    self.links.append((rel, attrs["href"]))

    def handle_endtag(self, tag):
        if tag == "head":
            self.in_head = False


def verify_hosted_favicons(origin, static, protection=None):
    if protection:
        require(origin == ORIGINS["staging"][0], "Protection credential requires the staging origin")
    opener = urllib.request.build_opener(NoRedirect())
    headers = {"Cache-Control": "no-cache", "User-Agent": "OnesaDroneRelease/1.0"}
    if protection:
        headers["x-vercel-protection-bypass"] = protection

    def read(path, types, limit):
        url = origin + path
        with opener.open(urllib.request.Request(url, headers=headers), timeout=10) as response:
            require(response.status == 200 and response.geturl() == url, "Unexpected favicon probe response")
            require(response.headers.get_content_type() in types, "Incorrect media type for " + path)
            body = response.read(limit + 1)
            require(0 < len(body) <= limit, "Unexpected response size for " + path)
            return body

    expected_links = {
        ("apple-touch-icon" if name == "apple-touch-icon.png" else "icon", origin + "/" + name)
        for name in FAVICON_TYPES
    }
    for path in ("/", "/track/favicon-check"):
        markup = read(path, {"text/html"}, 256 * 1024)
        parser = IconLinks()
        parser.feed(markup.decode("utf-8"))
        parser.close()
        base = urljoin(origin + path, parser.base or "")
        links = {(rel, urljoin(base, href)) for rel, href in parser.links}
        require(links == expected_links, "Incorrect favicon links on " + path)
    for name, types in FAVICON_TYPES.items():
        expected = (static / name).read_bytes()
        require(read("/" + name, types, len(expected)) == expected, "Incorrect favicon bytes for " + name)


class Client:
    def __init__(self, api, origin):
        require(
            (origin, api)
            in {(value[0], value[1]) for value in ORIGINS.values()}
            | {(value[0], value[0]) for value in ORIGINS.values()},
            "Foreign HTTP destination",
        )
        self.api, self.origin, self.csrf = api, origin, ""
        self.protection_bypass = None
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(NoRedirect(), urllib.request.HTTPCookieProcessor(self.jar))

    def call(self, path, method="GET", data=None, expected=200):
        require(path.startswith("/api/v1/") and ".." not in path, "HTTP path refused")
        headers = {
            "Origin": self.origin,
            "Content-Type": "application/json",
            "X-CSRF-Token": self.csrf,
            "User-Agent": "OnesaDroneOwnerQualification/1",
        }
        if self.protection_bypass:
            require(
                self.api == self.origin == ORIGINS["staging"][0],
                "Exact staging protection destination required",
            )
            headers["x-vercel-protection-bypass"] = self.protection_bypass
        if method != "GET":
            headers["Idempotency-Key"] = __import__("uuid").uuid4().hex
        request = urllib.request.Request(
            self.api + path,
            data=canonical(data) if data is not None else None,
            method=method,
            headers=headers,
        )
        try:
            response = self.opener.open(request, timeout=25)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            require(
                response.status == expected,
                "Unexpected HTTP status: " + str(response.status) + " on " + path.split("/")[3],
            )
            raw = response.read(2 * 1024 * 1024 + 1)
            require(len(raw) <= 2 * 1024 * 1024, "HTTP response bound")
            return json.loads(raw)

    def login(self, account):
        user = self.call("/api/v1/auth/login", "POST", {k: account[k] for k in ["email", "password"]})
        self.csrf = user["csrf"]
        require(
            len(list(self.jar)) == 1
            and all(
                cookie.secure and cookie.domain_specified is False and cookie.has_nonstandard_attr("HttpOnly")
                for cookie in self.jar
            ),
            "Secure private session cookie required",
        )
        return user


class Runner:
    def __init__(self, binding, context, phase):
        require(os.geteuid() == 0 and not os.getenv("GITHUB_ACTIONS"), "External root-owner runner required")
        selected_plan = CANONICAL_PLAN if binding.get("repository") == CANONICAL_REPOSITORY else PLAN
        self.plan = json.loads(private(selected_plan).read_text(), object_pairs_hook=shared_identity.unique)
        validate_plan(self.plan, binding)
        self.binding, self.context, self.phase = binding, context, phase
        self.folder = private(self.plan["evidence_root"], directory=True)
        self.count = 0
        self.component = binding["component"]
        record = self.check_context()
        if self.plan.get("qualification_profile") == shared_identity.PROFILE and phase in {
            "staging",
            "deploy",
        }:
            shared_identity.renew_credentials(self, record)

    def check_context(self):
        """Verify the exact reserved operation and its complete signed ancestry.

        Historical production inspection remains read-only and may inspect expired
        or revoked authority. No other phase may use historical authority or borrow
        an unrelated authorization ID from a caller's context.
        """
        self.context_records = []
        supplied = set(self.context)
        if self.phase == "staging":
            require(supplied == {"context_id"}, "Exact staging context required")
            key, kind = "context_id", "context"
        elif self.phase == "deploy":
            require(supplied == {"operation_id", "authorization_id"}, "Exact reserved deployment required")
            key, kind = "operation_id", "deployment-intent"
        elif self.phase == "production":
            require(
                supplied == {"operation_id", "read_only"} and self.context["read_only"] is True,
                "Historical inspection must remain read-only",
            )
            key, kind = "operation_id", "deployment-intent"
        else:
            require(self.phase == "operations", "Unknown signed runner phase")
            if supplied == {"context_id"}:
                key, kind = "context_id", "context"
            elif supplied == {"qualification_id", "owner_decision"}:
                require(self.context["owner_decision"] == "approve", "Exact owner decision required")
                key, kind = "qualification_id", "qualification"
            else:
                require(
                    supplied == {"authorization_id", "before_deployment"}
                    and self.context["before_deployment"] is True,
                    "Exact predeployment authority required",
                )
                key, kind = "authorization_id", "authorization"
        historical = self.phase == "production"
        identifier = self.context[key]
        require(
            isinstance(identifier, str) and str(UUID(identifier)) == identifier,
            "Canonical signed context identifier required",
        )
        store = private(self.plan["issuer_store"], directory=True)
        trust_path, policy_path = private(store / "trust.json"), private(store / "policy.json")
        public, ledger = private(store / "public.pem"), private(store / "records.sqlite")
        anchor_path = private("/etc/onesa/oracle-release-trust.json")
        trust = json.loads(trust_path.read_bytes(), object_pairs_hook=shared_identity.unique)
        registry = json.loads(anchor_path.read_bytes(), object_pairs_hook=shared_identity.unique)
        anchor = registry.get("installations", {}).get(str(store))
        require(
            registry.get("schema_version") == 1
            and anchor
            and anchor.get("active") is True
            and all(
                anchor.get(field) == trust[field]
                for field in ["installation_id", "key_id", "verifier_sha256", "policy_sha256"]
            ),
            "Uncommissioned runner custody",
        )
        executable = private(Path(__file__).resolve())
        verifier = executable.with_name("oracle_owner.py")
        if not verifier.exists():
            verifier = executable.parent.parent / "oracle_owner.py"
        verifier = private(verifier)
        openssl = CONTEXT_OPENSSL
        require(
            digest(verifier) == trust["verifier_sha256"]
            and digest(policy_path) == trust["policy_sha256"]
            and digest(public) == trust["key_id"]
            and digest(openssl) == trust["openssl_sha256"],
            "Commissioned source/policy/key pin changed",
        )
        policy = json.loads(policy_path.read_bytes(), object_pairs_hook=shared_identity.unique)
        scope = component_scope(self.binding)
        if self.binding["repository"] == CANONICAL_REPOSITORY:
            canonical_custody(self.plan, self.binding, policy, verifier)
        profile = policy["components"].get(scope)
        require(
            profile
            and set(profile["runners"]) == set(CHECKS)
            and all(CHECKS[phase] <= set(profile["required_checks"][phase]) for phase in CHECKS),
            "Commissioned component/check policy required",
        )
        runner = profile["runners"][self.phase]
        require(
            runner["path"] == str(executable)
            and runner["sha256"] == digest(executable)
            and executable.is_relative_to(private(trust["runner_root"], directory=True)),
            "Pinned owner runner source changed",
        )
        instant = datetime.now(timezone.utc)
        records, indexed, active = {}, {}, set()
        context_state = None
        deployment_state = None
        latest_decision = None
        with sqlite3.connect("file:" + str(ledger) + "?mode=ro", uri=True, timeout=20) as db:

            def verify(selected, expected_kind):
                require(
                    isinstance(selected, str) and str(UUID(selected)) == selected,
                    "Canonical ancestor identifier required",
                )
                require(selected not in active, "Signed context ancestry cycle")
                if selected in records:
                    require(records[selected]["kind"] == expected_kind, "Signed ancestor kind changed")
                    return records[selected]
                require(len(records) < 8, "Signed context ancestry bound")
                row = db.execute(
                    "SELECT envelope,revoked,parent,kind,scope,created FROM records WHERE id=?", (selected,)
                ).fetchone()
                require(row and (historical or row[1] == 0), "Signed context missing/revoked")
                envelope = json.loads(row[0], object_pairs_hook=shared_identity.unique)
                record, signature = envelope["record"], envelope["signature"]
                require(
                    signature["algorithm"] == "Ed25519" and signature["key_id"] == trust["key_id"],
                    "Foreign context signer",
                )
                require(
                    type(record["schema_version"]) is int
                    and record["schema_version"] == 1
                    and record["id"] == selected
                    and record["kind"] == row[3] == expected_kind
                    and record["parent"] == row[2]
                    and record["issued_at"] == row[5]
                    and row[4] == scope
                    and record["binding"] == self.binding,
                    "Signed context source/phase/index differs",
                )
                provenance = record["owner_provenance"]
                require(
                    type(record["workflow_run_id"]) is int
                    and record["workflow_run_id"] == 0
                    and record["execution_context"]
                    == (
                        "owner-operated-oracle-staging"
                        if expected_kind in {"context", "qualification"}
                        else "owner-operated-oracle-release"
                    )
                    and provenance["owner"] == "DruHustle"
                    and provenance["mechanism"] == "commissioned-pinned-OpenSSH-and-authenticated-owner"
                    and provenance["installation_id"] == trust["installation_id"]
                    and provenance["verifier_sha256"] == trust["verifier_sha256"],
                    "Owner-run signed provenance required",
                )
                issued, expiry = (
                    datetime.fromisoformat(record[field]) for field in ["issued_at", "expires_at"]
                )
                require(
                    issued.tzinfo is not None
                    and expiry.tzinfo is not None
                    and timedelta(0) < expiry - issued <= timedelta(hours=24)
                    and (historical or issued <= instant < expiry),
                    "Signed context or ancestor expired",
                )
                with tempfile.TemporaryDirectory(dir=self.folder) as directory:
                    payload, sig = Path(directory) / "payload", Path(directory) / "signature"
                    payload.write_bytes(canonical(record))
                    payload.chmod(0o600)
                    sig.write_bytes(base64.b64decode(signature["value"], validate=True))
                    sig.chmod(0o600)
                    self.run(
                        [
                            str(openssl),
                            "pkeyutl",
                            "-verify",
                            "-rawin",
                            "-pubin",
                            "-inkey",
                            str(public),
                            "-sigfile",
                            str(sig),
                            "-in",
                            str(payload),
                        ]
                    )
                active.add(selected)
                records[selected], indexed[selected] = record, row
                if expected_kind == "context":
                    require(
                        record["parent"] is None
                        and record["details"]["qualification_environment"] == "staging",
                        "Original staging context required",
                    )
                elif expected_kind == "qualification":
                    verify(record["parent"], "context")
                elif expected_kind == "authorization-attempt":
                    require(
                        record["details"]["decision"] == "PENDING", "Original owner decision attempt required"
                    )
                    verify(record["parent"], "qualification")
                elif expected_kind == "authorization":
                    require(
                        record["details"]["decision"] == "approve"
                        and record["details"]["physical_hardware_authorized"] is False,
                        "Scoped owner software authorization required",
                    )
                    verify(record["parent"], "qualification")
                    attempt = verify(record["details"]["attempt_id"], "authorization-attempt")
                    require(attempt["parent"] == record["parent"], "Owner decision qualification changed")
                else:
                    require(
                        expected_kind == "deployment-intent"
                        and record["details"]["authorization"] == record["parent"]
                        and type(record["details"]["provider_request_budget"]) is int
                        and record["details"]["provider_request_budget"] == 1
                        and record["details"]["automatic_retry"] is False,
                        "Single reserved deployment intent required",
                    )
                    verify(record["parent"], "authorization")
                active.remove(selected)
                return record

            record = verify(identifier, kind)
            contexts = [value for value in records.values() if value["kind"] == "context"]
            require(len(contexts) == 1, "One original qualification context required")
            context_state = db.execute(
                "SELECT state FROM contexts WHERE id=?", (contexts[0]["id"],)
            ).fetchone()
            require(
                context_state == ("reserved" if kind == "context" else "consumed",),
                "Signed context is not durably reserved/consumed",
            )
            if kind == "deployment-intent":
                authorization = records[record["parent"]]
                deployment_state = db.execute(
                    "SELECT state,authorization,qualification FROM deployments WHERE id=?", (identifier,)
                ).fetchone()
                require(
                    deployment_state
                    and deployment_state[1:] == (authorization["id"], authorization["parent"])
                    and deployment_state[0]
                    in (
                        {"request-recorded", "deployed-unverified", "accepted"}
                        if historical
                        else {"request-recorded"}
                    ),
                    "Exact deployment reservation required",
                )
                if not historical:
                    require(
                        self.context["authorization_id"] == authorization["id"],
                        "Caller authorization differs from reserved operation",
                    )
            if not historical and kind in {"authorization", "deployment-intent"}:
                authorization = record if kind == "authorization" else records[record["parent"]]
                latest_decision = db.execute(
                    "SELECT id FROM records WHERE scope=? AND kind='authorization-attempt' ORDER BY sequence DESC LIMIT 1",
                    (scope,),
                ).fetchone()
                require(
                    latest_decision == (authorization["details"]["attempt_id"],),
                    "Owner authorization superseded by a newer decision",
                )
            # Detect revocation or reservation changes while signatures were checked.
            for selected, expected in indexed.items():
                require(
                    db.execute(
                        "SELECT envelope,revoked,parent,kind,scope,created FROM records WHERE id=?",
                        (selected,),
                    ).fetchone()
                    == expected,
                    "Signed authority changed during verification",
                )
            require(
                db.execute("SELECT state FROM contexts WHERE id=?", (contexts[0]["id"],)).fetchone()
                == context_state,
                "Qualification reservation changed during verification",
            )
            if deployment_state is not None:
                require(
                    db.execute(
                        "SELECT state,authorization,qualification FROM deployments WHERE id=?", (identifier,)
                    ).fetchone()
                    == deployment_state,
                    "Deployment reservation changed during verification",
                )
            if latest_decision is not None:
                require(
                    db.execute(
                        "SELECT id FROM records WHERE scope=? AND kind='authorization-attempt' ORDER BY sequence DESC LIMIT 1",
                        (scope,),
                    ).fetchone()
                    == latest_decision,
                    "Owner decision changed during verification",
                )
        require(
            json.loads(private(anchor_path).read_bytes(), object_pairs_hook=shared_identity.unique)
            == registry
            and json.loads(private(trust_path).read_bytes(), object_pairs_hook=shared_identity.unique)
            == trust
            and digest(private(policy_path)) == trust["policy_sha256"]
            and digest(private(public)) == trust["key_id"]
            and digest(private(verifier)) == trust["verifier_sha256"]
            and digest(private(executable)) == runner["sha256"]
            and digest(openssl) == trust["openssl_sha256"],
            "Commissioned custody changed during verification",
        )
        if not historical:
            require(
                all(
                    datetime.now(timezone.utc) < datetime.fromisoformat(value["expires_at"])
                    for value in records.values()
                ),
                "Signed authority expired during verification",
            )
        self.context_records = list(records.values())
        return record

    def run(self, args, data=None, timeout=180, persist_stdout=True):
        self.count += 1
        try:
            result = subprocess.run(
                [str(x) for x in args], input=data, capture_output=True, timeout=timeout, check=False
            )
        except subprocess.TimeoutExpired as error:
            prefix = self.folder / (str(time.time_ns()) + "-interrupted")
            write(
                prefix.with_suffix(".json"), {"state": "INTERRUPTED_INSPECT_ONLY", "automatic_retry": False}
            )
            write(prefix.with_suffix(".stderr"), error.stderr or b"")
            if persist_stdout:
                write(prefix.with_suffix(".stdout"), error.stdout or b"")
            raise ValueError("Command interrupted; inspect retained operation") from None
        # Logs may contain private diagnostics; they never go to caller stdout.
        prefix = self.folder / (str(time.time_ns()) + "-" + str(self.count))
        write(
            prefix.with_suffix(".stdout"),
            result.stdout
            if persist_stdout
            else canonical(
                {
                    "bytes": len(result.stdout),
                    "sha256": hashlib.sha256(result.stdout).hexdigest(),
                    "plaintext_not_persisted": True,
                }
            ),
        )
        write(prefix.with_suffix(".stderr"), result.stderr)
        require(result.returncode == 0, "Command failed; inspect private diagnostic " + prefix.name)
        return result.stdout

    def compose(self, slot, *args, data=None, timeout=180, persist_stdout=True):
        config = self.plan["slots"][slot]
        return self.run(
            [
                "/usr/bin/docker",
                "compose",
                "--project-name",
                config["project"],
                "--env-file",
                config["images_env"],
                "-f",
                self.plan["compose_file"],
                *args,
            ],
            data,
            timeout,
            persist_stdout,
        )

    def identity(self, slot):
        config = self.plan["slots"][slot]
        name = config["project"] + "-api-1"
        raw = self.run(
            [
                "/usr/bin/docker",
                "inspect",
                "--format",
                "{{json .Image}} {{json .Config.Labels}} {{json .HostConfig.PortBindings}} {{json .State.Health.Status}}",
                name,
            ]
        )
        decoder = json.JSONDecoder()
        values = []
        text = raw.decode().strip()
        while text:
            value, end = decoder.raw_decode(text)
            values.append(value)
            text = text[end:].lstrip()
        image, labels, ports, health = values
        require(
            image == self.plan["runtime_images"][self.plan["api_image"]]
            and labels["org.onesa.source-commit"] == self.binding["candidate_commit"]
            and labels["org.onesa.mode"] == "simulation",
            "Serving runtime/source differs",
        )
        require(
            health == "healthy"
            and ports == {"8400/tcp": [{"HostIp": "127.0.0.1", "HostPort": str(config["port"])}]},
            "Health/loopback binding differs",
        )
        return image

    def accepted_runtime(self, slot):
        config = self.plan["slots"][slot]
        raw = self.run(
            ["/usr/bin/docker", "inspect", "--type=container", config["project"] + "-api-1"],
            persist_stdout=False,
        )
        require(len(raw) <= 1024 * 1024, "Runtime observation size bound")
        rows = json.loads(raw, object_pairs_hook=shared_identity.unique)
        require(isinstance(rows, list) and len(rows) == 1, "One exact accepted runtime required")
        row = rows[0]
        require(
            re.fullmatch(r"[a-f0-9]{64}", row["Id"])
            and row["Name"] == "/" + config["project"] + "-api-1"
            and row["Image"] == self.plan["runtime_images"][self.plan["api_image"]]
            and row["Config"]["Labels"]["org.onesa.source-commit"] == self.binding["candidate_commit"]
            and row["State"]["Running"] is True
            and row["State"]["Status"] == "running"
            and row["State"]["Health"]["Status"] == "healthy",
            "Accepted runtime changed or unhealthy",
        )
        images = shared_identity.values(config["images_env"])
        expected = shared_identity.values(images["DRONE_RUNTIME_ENV_FILE"])
        values = dict(item.split("=", 1) for item in row["Config"]["Env"])
        require(
            len(values) == len(row["Config"]["Env"])
            and all(values.get(key) == value for key, value in expected.items()),
            "Running identity configuration differs",
        )
        fingerprint = {
            "Config": row["Config"],
            "HostConfig": row["HostConfig"],
            "Mounts": row["Mounts"],
            "Networks": {
                name: value["NetworkID"] for name, value in row["NetworkSettings"]["Networks"].items()
            },
        }
        return {
            "container_id": row["Id"],
            "image_id": row["Image"],
            "source_commit": self.binding["candidate_commit"],
            "configuration_sha256": hashlib.sha256(canonical(fingerprint)).hexdigest(),
        }

    def preserved(self):
        for name, image in self.plan["preserved_containers"].items():
            actual = self.run(["/usr/bin/docker", "inspect", "--format", "{{.Image}}", name]).decode().strip()
            require(actual == image, "Independent workload changed: " + name)
        require(shutil.disk_usage("/").free >= 4 * 1024**3, "Oracle disk reserve below 4 GiB")
        available = next(
            int(line.split()[1]) * 1024
            for line in Path("/proc/meminfo").read_text().splitlines()
            if line.startswith("MemAvailable:")
        )
        require(available >= 1024**3, "Oracle memory reserve below 1 GiB")

    def initialize_backend(self, slot):
        config = self.plan["slots"][slot]
        if not config["provision_database"]:
            existing = (
                self.run(
                    ["/usr/bin/docker", "inspect", "--format", "{{.Image}}", config["project"] + "-api-1"]
                )
                .decode()
                .strip()
            )
            require(
                existing == config["previous_image"],
                "Existing Drone image changed before preservation update",
            )
            before = self.verify_storage(slot)
            self.compose(slot, "up", "-d", "--wait", "--wait-timeout", "90", "db")
            self.compose(slot, "run", "--rm", "-T", "migrate")
            if self.plan.get("qualification_profile") == shared_identity.PROFILE:
                # The additive migration is owned by the existing migrator.
                # Session rows are mutable; imported workspace grants are read-only.
                sql = b"BEGIN; GRANT SELECT,INSERT,UPDATE,DELETE ON public.identity_transactions,public.identity_sessions TO drone_runtime; GRANT SELECT ON public.managed_identity_memberships TO drone_runtime; COMMIT;"
                self.compose(
                    slot,
                    "exec",
                    "-T",
                    "db",
                    "psql",
                    "-X",
                    "-q",
                    "-v",
                    "ON_ERROR_STOP=1",
                    "-U",
                    "drone_owner",
                    "-d",
                    "drone",
                    data=sql,
                )
            self.compose(slot, "up", "-d", "--wait", "--wait-timeout", "90", "api")
            self.identity(slot)
            require(before == self.verify_storage(slot), "Existing Drone records changed during image update")
            return
        self.compose(slot, "up", "-d", "--wait", "--wait-timeout", "90", "db")
        self.compose(slot, "run", "--rm", "-T", "migrate")
        # This file contains only the new slot's schema grants and generated login.
        self.compose(
            slot,
            "exec",
            "-T",
            "db",
            "psql",
            "-X",
            "-q",
            "-v",
            "ON_ERROR_STOP=1",
            "-U",
            "drone_owner",
            "-d",
            "drone",
            data=private(config["grants_file"]).read_bytes(),
        )
        fixture = json.loads(private(config["fixture_file"]).read_text())
        for account in [fixture["operator"], fixture["foreign"]]:
            secret = (account["password"] + "\n") * 2
            self.compose(
                slot,
                "run",
                "--rm",
                "-T",
                "migrate",
                "python",
                "-m",
                "backend.app.cli",
                "bootstrap",
                "--email",
                account["email"],
                "--tenant",
                "Synthetic Drone " + slot,
                data=secret.encode(),
            )
        self.compose(
            slot,
            "run",
            "--rm",
            "-T",
            "migrate",
            "python",
            "-m",
            "backend.app.cli",
            "seed",
            "--email",
            fixture["operator"]["email"],
        )
        self.compose(slot, "up", "-d", "--wait", "--wait-timeout", "90", "api")
        self.identity(slot)

    def api_check(self, slot, workflow=False):
        config = self.plan["slots"][slot]
        shared = self.plan.get("qualification_profile") == shared_identity.PROFILE
        fixture = (
            shared_identity.credentials(self.plan, self.binding, slot)["accounts"]
            if shared
            else json.loads(private(config["fixture_file"]).read_text())
        )
        require(
            shared
            or all(
                re.fullmatch(r"[a-z0-9._+-]+@example\.test", account["email"])
                and len(account["password"]) >= 14
                for account in fixture.values()
            ),
            "Only owned synthetic fixture identities are permitted",
        )
        api, origin = (config["origin"] if shared else config["api_origin"]), config["origin"]
        guest = Client(api, origin)
        if shared and config.get("protection_bypass_file"):
            guest.protection_bypass = private(config["protection_bypass_file"]).read_text().strip()
        require(
            guest.call("/api/v1/health")["mode"] == "simulation"
            and guest.call("/api/v1/ready")["status"] == "ready",
            "Live/readiness unavailable",
        )
        guest.call("/api/v1/operations", expected=401)
        require(
            guest.call("/api/v1/auth/config")["shared_account"] is shared,
            "Explicit authentication profile differs",
        )
        if shared:
            guest.call(
                "/api/v1/auth/login",
                "POST",
                {"email": fixture["operator"]["email"], "password": "not-a-credential"},
                409,
            )
            self.verify_identity_probe()
        client = Client(api, origin)
        user = (
            shared_identity.login(self, client, slot, "operator")
            if shared
            else client.login(fixture["operator"])
        )
        require(user["role"] == "admin", "Fixture role differs")
        operations = client.call("/api/v1/operations")
        require(operations["mode"] == "simulation" and operations["aircraft"], "Illustrative fleet missing")
        monitor = client.call("/api/v1/infrastructure")
        services = {row["name"]: row["status"] for row in monitor["services"]}
        require(
            all(services.get(k) == "healthy" for k in ["Backend", "Database", "Telemetry"])
            and services.get("Simulation") in {"healthy", "idle"}
            and monitor["metrics"]["worker_failures"] == 0,
            "Operational monitoring degraded",
        )
        controls = client.call("/api/v1/security")["controls"]
        require(
            controls["simulation_only"] is True and controls["physical_adapter"] == "disabled",
            "Physical authority detected",
        )
        if workflow:
            mission = client.call(
                "/api/v1/missions",
                "POST",
                {
                    "label": "Owner qualification " + self.context["context_id"][:8],
                    "package_weight": 1.2,
                    "package_kind": "standard",
                    "origin": {"lat": 52.52, "lon": 13.405},
                    "destination": {"lat": 52.523, "lon": 13.411},
                    "scenario": "nominal",
                },
                201,
            )
            token, mission = mission["tracking_token"], mission["mission"]
            foreign = Client(api, origin)
            if shared:
                shared_identity.login(self, foreign, slot, "foreign")
            else:
                foreign.login(fixture["foreign"])
            foreign.call("/api/v1/missions/" + mission["id"] + "/history", expected=404)
            viewer = fixture["viewer"]
            if not shared:
                self.ensure_viewer(client, viewer)
            reader = Client(api, origin)
            if shared:
                shared_identity.login(self, reader, slot, "viewer")
            else:
                reader.login(viewer)
            reader.call(
                "/api/v1/missions/" + mission["id"] + "/commands",
                "POST",
                {"action": "plan", "revision": mission["revision"]},
                403,
            )
            for action in ["plan", "validate", "authorize", "launch"]:
                mission = client.call(
                    "/api/v1/missions/" + mission["id"] + "/commands",
                    "POST",
                    {"action": action, "revision": mission["revision"]},
                )
            until = time.monotonic() + 120
            while time.monotonic() < until:
                current = client.call("/api/v1/operations")
                mission = next(row for row in current["missions"] if row["id"] == mission["id"])
                if mission["state"] == "completed":
                    break
                require(
                    mission["state"] not in {"aborted", "cancelled", "paused"}, "Qualification mission failed"
                )
                time.sleep(1)
            require(
                mission["state"] == "completed" and mission["delivered"], "Virtual delivery not completed"
            )
            history = client.call("/api/v1/missions/" + mission["id"] + "/history")
            require(
                history["telemetry"] and history["events"][-1]["state"] == "completed",
                "Persistence/history unavailable",
            )
            tracking = guest.call("/api/v1/tracking/" + token)
            require(
                tracking["delivered"]
                and not {"aircraft_id", "position", "destination", "origin", "label"} & tracking.keys(),
                "Tracking privacy differs",
            )
        return {"authentication": True, "tenant_scope": workflow, "persistent_fleet": True}

    def ensure_viewer(self, client, account):
        existing = next((u for u in client.call("/api/v1/users") if u["email"] == account["email"]), None)
        if existing:
            require(
                existing["role"] == "viewer" and existing["active"] is True,
                "Existing fixture authority changed",
            )
        else:
            client.call("/api/v1/users", "POST", {**account, "role": "viewer"}, 201)

    def verify_storage(self, slot, database=None):
        script = r"""
import hashlib,json
from sqlalchemy import select,func,text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import SQLAlchemyError
from backend.app.config import Settings
from backend.app.db import Store
from backend.app.models import Tenant,Aircraft,Mission,MissionEvent,Audit,Telemetry
from backend.app.service import j
from autonomy.safety_supervisor.supervisor import physical_command
cfg=Settings();cfg.validate();url=make_url(cfg.database_url)
assert cfg.secure and cfg.worker and not cfg.ai_url and not cfg.ai_session
try:physical_command('arm')
except PermissionError:pass
else:raise AssertionError('Physical command accepted')
if DATABASE is not None:url=url.set(database=DATABASE)
identity_enabled=getattr(cfg,'identity_enabled',False)
s=Store(url.render_as_string(hide_password=False),**({'identity_enabled':True} if identity_enabled else {}));s.verify()
with s.session() as db:
    assert db.execute(text('SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()')).scalar() is True
    assert db.execute(text("SELECT current_user")).scalar()=='drone_login'
    for table,privilege in [('audits','DELETE'),('audits','UPDATE'),('mission_events','DELETE')]:
        assert db.execute(text('SELECT has_table_privilege(current_user,:table,:privilege)'),{'table':table,'privilege':privilege}).scalar() is False
    assert db.execute(text("SELECT has_schema_privilege(current_user,'public','CREATE')")).scalar() is False
    if identity_enabled:
        for table in ['identity_transactions','identity_sessions']:
            for privilege in ['SELECT','INSERT','UPDATE','DELETE']:
                assert db.execute(text('SELECT has_table_privilege(current_user,:table,:privilege)'),{'table':table,'privilege':privilege}).scalar() is True
    counts={m.__tablename__:db.scalar(select(func.count()).select_from(m)) for m in [Tenant,Aircraft,Mission,MissionEvent,Audit,Telemetry]}
    for tenant in db.scalars(select(Tenant)):
        rows=list(db.scalars(select(Audit).where(Audit.tenant_id==tenant.id)))
        remaining={a.previous:a for a in rows};previous='';seen=0
        assert len(remaining)==len(rows)
        while previous in remaining:
            a=remaining.pop(previous)
            assert hashlib.sha256(j([a.id,a.tenant_id,a.at,a.actor,a.action,a.detail,a.correlation_id,a.previous]).encode()).hexdigest()==a.digest
            previous=a.digest;seen+=1
        assert not remaining and seen==len(rows) and previous==tenant.audit_head
bad=Store(url.set(query={**url.query,'sslrootcert':'/etc/ssl/cert.pem'}).render_as_string(hide_password=False))
try:
    with bad.session() as db:db.execute(text('SELECT 1'))
except SQLAlchemyError:pass
else:raise AssertionError('Untrusted database CA accepted')
print(json.dumps({'counts':counts,'schema_verified':True,'tls_and_wrong_ca':True,'runtime_grants':True,'tenant_audit_chains':True}))
""".replace("DATABASE", repr(database))
        return json.loads(self.compose(slot, "exec", "-T", "api", "python", "-", data=script.encode()))

    def rollback_readiness(self):
        recovery = json.loads(private(self.plan["rollback_file"]).read_text())
        shared = self.plan.get("qualification_profile") == shared_identity.PROFILE
        require(
            recovery["source_commit"] == self.binding["candidate_commit"]
            and recovery["strategy"]
            == ("retained-identity-disabled-v1" if shared else "first-release-disable-only")
            and recovery["preserve_database"] is True
            and recovery["physical_interfaces_disabled"] is True,
            "First-release rollback plan differs",
        )
        for image in [self.plan["api_image"], self.plan["database_image"], self.plan["probe_image"]]:
            self.run(
                [
                    "/usr/bin/docker",
                    "image",
                    "inspect",
                    "--format",
                    "{{.Id}}",
                    self.plan["runtime_images"][image],
                ]
            )
        for name, expected in self.plan["retained_artifacts"].items():
            require(digest(private(name)) == expected, "Rollback artifact is missing or changed")
        if shared:
            import oracle_drone_rollback

            return oracle_drone_rollback.gate(self)
        return None

    def frontend_files(self, slot):
        artifact = private(self.plan["slots"][slot]["frontend_artifact"], directory=True)
        manifest = json.loads((artifact / "release.json").read_text())
        require(
            manifest["source_commit"] == self.binding["candidate_commit"]
            and manifest["environment"] == slot
            and manifest["project_id"] == self.plan["vercel_project_id"],
            "Frontend artifact identity differs",
        )
        require(manifest["backend_origin"] == ORIGINS[slot][1], "Frontend/API environment crossed")
        if self.binding["repository"] == CANONICAL_REPOSITORY:
            require(manifest.get("source_binding") == source_binding(self.binding),
                    "Canonical frontend package source differs")
        for name, expected in manifest["files"].items():
            require(not name.startswith("/") and ".." not in Path(name).parts, "Artifact path refused")
            require(digest(artifact / ".vercel/output/static" / name) == expected, "Frontend bytes changed")
        require(
            digest(artifact / ".vercel/output/config.json") == manifest["routing_sha256"], "Routing changed"
        )
        expected_files = json.loads(private(self.plan["build_manifests"]["frontend"]).read_text())["files"]
        require(manifest["files"] == expected_files, "Frontend differs from the native build")
        actual_files = {
            str(p.relative_to(artifact / ".vercel/output/static"))
            for p in (artifact / ".vercel/output/static").rglob("*")
            if p.is_file()
        }
        require(actual_files == set(manifest["files"]), "Unreviewed frontend file present")
        return artifact

    def vercel(self, args, operation=None, artifact=None, data=None):
        custody = private(self.plan["vercel_custody"], directory=True)
        auth = json.loads(private(custody / "auth.json").read_text())
        require(
            auth.get("expiresAt", 0) > time.time() + 3600,
            "Provider custody needs normal owner renewal before a request",
        )
        command = [
            "/usr/bin/docker",
            "run",
            "--rm",
            "--read-only",
            "--cap-drop",
            "ALL",
            "--security-opt",
            "no-new-privileges:true",
            "--memory",
            "384m",
            "--cpus",
            "0.25",
            "--tmpfs",
            "/root:rw,nosuid,nodev,size=32m",
            "--tmpfs",
            "/tmp:rw,nosuid,nodev,size=32m",
            "-e",
            "VERCEL_TELEMETRY_DISABLED=1",
            "-e",
            "CI=1",
            "-v",
            str(custody) + ":/private/vercel:rw",
        ]
        if artifact:
            command += [
                "-v",
                str(artifact) + ":/artifact:ro",
                "--tmpfs",
                "/work:rw,nosuid,nodev,size=64m",
                "--entrypoint",
                "/bin/sh",
            ]
        if operation:
            transport = self.folder / (operation + "-transport")
            transport.mkdir(mode=0o700)
            write(
                transport / "scope.json",
                {
                    "operation_id": operation,
                    "request_budget": 1,
                    "repository": self.binding["repository"],
                    **({"schema_version": 2, "repository_id": CANONICAL_REPOSITORY_ID,
                        "product": "drone", "source_path": "onesa-drone"}
                       if self.binding["repository"] == CANONICAL_REPOSITORY else {}),
                    "component": "frontend",
                    "environment": "production" if self.phase == "deploy" else "staging",
                },
            )
            shutil.copyfile(private(self.plan["transport_guard"]), transport / "guard.cjs")
            (transport / "guard.cjs").chmod(0o600)
            command += [
                "-v",
                str(transport) + ":/private/transport:rw",
                "-e",
                "ONESA_ORACLE_VERIFIER_PRELOAD=1",
                "-e",
                "NODE_OPTIONS=--require=/private/transport/guard.cjs",
            ]
        command += [self.plan["vercel_cli_image"]]
        if artifact:
            command += [
                "-c",
                'cp -R /artifact/. /work/ && exec node /opt/onesa-vercel-tool/node_modules/vercel/dist/index.js "$@"',
                "vercel",
            ]
        command += [
            *args,
            "--scope",
            "druhustles-projects",
            "--global-config",
            "/private/vercel",
        ]
        return self.run(command, data, timeout=300)

    def deploy_frontend(self, slot, identifier):
        artifact = self.frontend_files(slot)
        args = [
            "deploy",
            "--prebuilt",
            "--archive=tgz",
            "--cwd",
            "/work",
            "--meta",
            "onesaOperationID=" + identifier,
            "--meta",
            "onesaSourceCommit=" + self.binding["candidate_commit"],
            "--meta",
            "gitCommitRef=" + ("main" if slot == "production" else "staging"),
        ]
        if slot == "production":
            args += ["--prod", "--skip-domain"]
        else:
            args.append("--target=preview")
        raw = self.vercel(args, operation=identifier, artifact=artifact).decode()
        urls = set(re.findall(r"https://onesa-drone-[a-z0-9-]+\.vercel\.app", raw))
        require(len(urls) == 1, "Provider create acknowledgement uncertain; inspect retained request")
        url = urls.pop()
        details = json.loads(self.vercel(["api", "/v13/deployments/" + url.removeprefix("https://")]))
        self.frontend_receipt_identity(details, slot, identifier)
        self.vercel(["alias", "set", url, ORIGINS[slot][0].removeprefix("https://")])
        self.alias_identity(slot, details["id"])
        receipt = {
            "deployment_id": details["id"],
            "url": url,
            "source": self.binding["candidate_commit"],
            "project_id": details["projectId"],
        }
        write(self.folder / (slot + "-frontend-receipt.json"), receipt)
        return receipt["deployment_id"]

    def frontend_receipt_identity(self, details, slot, identifier):
        require(
            details["projectId"] == self.plan["vercel_project_id"]
            and details.get("meta", {}).get("onesaSourceCommit") == self.binding["candidate_commit"]
            and details.get("meta", {}).get("onesaOperationID") == identifier
            and details.get("readyState") == "READY"
            and (
                details.get("target") == "production"
                if slot == "production"
                else details.get("target") in {None, "preview"}
            ),
            "Provider source/project/operation/target receipt differs; do not assign an alias",
        )

    def alias_identity(self, slot, deployment):
        host = ORIGINS[slot][0].removeprefix("https://")
        observed = json.loads(self.vercel(["api", "/v4/aliases/" + host]))
        require(
            observed.get("alias") == host
            and observed.get("projectId") == self.plan["vercel_project_id"]
            and observed.get("deploymentId") == deployment,
            "Canonical frontend alias differs from the provider receipt",
        )

    def probe_arguments(self, entrypoint=None):
        command = [
            "/usr/bin/docker",
            "run",
            "--rm",
            "--pull=never",
            "-i",
            "--read-only",
            "--cap-drop",
            "ALL",
            "--security-opt",
            "no-new-privileges:true",
            "--memory",
            "1024m",
            "--cpus",
            "0.5",
            "--pids-limit",
            "256",
            "-e",
            "LP_NUM_THREADS=2",
            "-e",
            "XDG_CONFIG_HOME=/tmp/onesa-chromium-config",
            "-e",
            "XDG_CACHE_HOME=/tmp/onesa-chromium-cache",
            "--tmpfs",
            "/tmp:rw,nosuid,nodev,size=192m",
        ]
        if entrypoint:
            command += ["--entrypoint", entrypoint]
        return command + [self.plan["runtime_images"][self.plan["probe_image"]]]

    def verify_identity_probe(self):
        paths = ["oracle_drone_identity_browser.mjs", "probe_policy.mjs"]
        raw = self.run(
            self.probe_arguments(entrypoint="sha256sum")
            + ["/probe/scripts/release/" + name for name in paths]
        )
        require(len(raw) <= 4096, "Bounded identity helper inspection required")
        observed = dict(line.split(None, 1)[::-1] for line in raw.decode().splitlines())
        expected = {
            "/probe/scripts/release/" + name: digest(private(Path(__file__).with_name(name)))
            for name in paths
        }
        require(observed == expected, "Identity probe bytes differ from the reviewed installed helpers")

    def browser(self, slot, workflow=False):
        config = self.plan["slots"][slot]
        shared = self.plan.get("qualification_profile") == shared_identity.PROFILE
        if shared:
            self.verify_identity_probe()
            body = {
                "identity": shared_identity.request(self, slot),
                "qualification_profile": shared_identity.PROFILE,
            }
        else:
            body = json.loads(private(config["fixture_file"]).read_text())["operator"]
        body = {**body, "origin": config["origin"], "workflow": workflow}
        bypass = config.get("protection_bypass_file")
        if bypass:
            body["protection_bypass"] = private(bypass).read_text().strip()
        # Only frontend promotions invoke this browser phase. Use the same
        # candidate package already checked against the native build manifest.
        artifact = self.frontend_files(slot)
        verify_hosted_favicons(config["origin"], artifact / ".vercel/output/static", body.get("protection_bypass"))
        raw = self.run(
            self.probe_arguments(),
            canonical(body),
            timeout=300,
        )
        observed = json.loads(raw)
        require(
            observed["state"] == "OBSERVED"
            and observed["mode"] == "simulation"
            and observed["physical_interfaces_used"] is False,
            "Browser observation incomplete",
        )
        require(
            all(
                observed["checks"].get(key) is True
                for key in ["authentication", "live_telemetry", "webgl", "responsive_accessibility"]
            ),
            "Browser check missing",
        )
        if workflow:
            require(observed["checks"].get("complete_delivery") is True, "Hosted delivery not demonstrated")
        if shared:
            require(
                observed.get("qualification_profile") == shared_identity.PROFILE
                and observed["checks"].get("shared_identity") is True,
                "Shared identity browser acceptance missing",
            )

    def backup_restore(self):
        slot = "staging"
        before = self.verify_storage(slot)
        archive = self.compose(
            slot,
            "exec",
            "-T",
            "db",
            "pg_dump",
            "-U",
            "drone_owner",
            "-d",
            "drone",
            "-Fc",
            "--no-owner",
            persist_stdout=False,
        )
        require(len(archive) <= 64 * 1024 * 1024, "Simulation backup exceeds approved initial bound")
        target = "drone_restore_" + __import__("uuid").uuid4().hex[:16]
        self.compose(slot, "exec", "-T", "db", "createdb", "-U", "drone_owner", target)
        self.compose(
            slot,
            "exec",
            "-T",
            "db",
            "pg_restore",
            "-U",
            "drone_owner",
            "-d",
            target,
            "--no-owner",
            "--exit-on-error",
            data=archive,
        )
        sql = "SELECT (SELECT count(*) FROM missions),(SELECT count(*) FROM mission_events),(SELECT count(*) FROM audits),(SELECT count(*) FROM telemetry)"
        original = self.compose(
            slot, "exec", "-T", "db", "psql", "-X", "-tA", "-U", "drone_owner", "-d", "drone", "-c", sql
        )
        restored = self.compose(
            slot, "exec", "-T", "db", "psql", "-X", "-tA", "-U", "drone_owner", "-d", target, "-c", sql
        )
        require(original == restored, "Restored operational counts differ")
        require(
            before == self.verify_storage(slot, database=target),
            "Restored schema, grants, counts or audit chain differs",
        )
        recipient = private(self.plan["backup_recipient"])
        encrypted = self.run(
            [
                "/usr/bin/openssl",
                "cms",
                "-encrypt",
                "-binary",
                "-aes-256-gcm",
                "-outform",
                "DER",
                "-recip",
                str(recipient),
            ],
            archive,
        )
        name = "staging-backup-" + str(time.time_ns()) + ".cms"
        write(self.folder / name, encrypted)
        write(
            self.folder / (name + ".json"),
            {
                "source": self.binding["candidate_commit"],
                "ciphertext_sha256": hashlib.sha256(encrypted).hexdigest(),
                "restored_counts_sha256": hashlib.sha256(restored).hexdigest(),
                "restore_database": target,
                "plaintext_dump_persisted": False,
            },
        )

    def execute(self):
        self.preserved()
        self.frontend_files("staging")
        self.frontend_files("production")
        rollback_proof = self.rollback_readiness()
        slot = "staging" if self.phase == "staging" else "production"
        deployment = None
        if self.phase == "staging":
            marker = self.folder / (self.context["context_id"] + "-" + self.component + "-intent.json")
            write(
                marker,
                {"context_id": self.context["context_id"], "binding": self.binding, "automatic_retry": False},
            )
            if self.component == "backend":
                self.initialize_backend(slot)
                self.api_check(slot, workflow=True)
                self.verify_storage(slot)
                # Restart the candidate simulation process and require its
                # persisted records to survive independently of the rollback proof.
                before = self.verify_storage(slot)
                self.compose(slot, "stop", "api")
                self.compose(slot, "up", "-d", "--wait", "--wait-timeout", "90", "api")
                self.identity(slot)
                require(before == self.verify_storage(slot), "Restart lost persisted records")
                deployment = self.identity(slot)
            else:
                self.identity(slot)
                deployment = self.deploy_frontend(slot, self.context["context_id"])
                self.browser(slot, workflow=True)
            self.backup_restore()
        elif self.phase == "operations":
            self.identity("staging")
            self.api_check("staging")
            self.backup_restore()
        elif self.phase == "deploy":
            marker = self.folder / (self.context["operation_id"] + "-" + self.component + "-intent.json")
            write(
                marker,
                {
                    "operation_id": self.context["operation_id"],
                    "binding": self.binding,
                    "automatic_retry": False,
                },
            )
            if self.component == "backend":
                self.initialize_backend(slot)
                self.api_check(slot)
                self.verify_storage(slot)
                deployment = self.identity(slot)
            else:
                self.identity(slot)
                deployment = self.deploy_frontend(slot, self.context["operation_id"])
        elif self.phase == "production":
            self.identity(slot)
            self.api_check(slot)
            self.verify_storage(slot)
            if self.component == "frontend":
                self.browser(slot)
                receipt = json.loads(private(self.folder / "production-frontend-receipt.json").read_text())
                details = json.loads(self.vercel(["api", "/v13/deployments/" + receipt["deployment_id"]]))
                self.alias_identity(slot, receipt["deployment_id"])
                require(
                    details["projectId"] == self.plan["vercel_project_id"]
                    and details.get("readyState") == "READY"
                    and details["meta"].get("onesaSourceCommit") == self.binding["candidate_commit"],
                    "Serving frontend receipt differs",
                )
                deployment = details["id"]
            else:
                deployment = self.identity(slot)
        else:
            raise ValueError("Unknown phase")
        self.preserved()
        runtime = (
            self.accepted_runtime(slot)
            if self.plan.get("qualification_profile") == shared_identity.PROFILE
            and self.phase in {"staging", "production"}
            else None
        )
        # Each phase reaches this only after its real commands and observations pass.
        return {
            "binding": self.binding,
            "environment": slot,
            "workflow_run_id": 0,
            "operation_id": self.context.get("operation_id"),
            "deployment_id": deployment,
            "checks": {name: "PASS" for name in CHECKS[self.phase]},
            "observed_at": datetime.now(timezone.utc).isoformat(),
            "physical_authority": False,
            "qualification_profile": self.plan.get("qualification_profile", "legacy-password-v1"),
            **({"rollback_proof": rollback_proof} if rollback_proof is not None else {}),
            **({"backend_runtime": runtime} if runtime is not None else {}),
        }


def main():
    raw = sys.stdin.buffer.read(128 * 1024 + 1)
    require(len(raw) <= 128 * 1024, "Runner input bound")
    value = json.loads(raw)
    result = Runner(value["binding"], value["context"], sys.argv[1]).execute()
    print(json.dumps(result, allow_nan=False))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("Drone owner runner failed; inspect private evidence; no automatic retry.", file=sys.stderr)
        raise SystemExit(1) from None
