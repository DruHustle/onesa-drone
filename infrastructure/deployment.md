# Deployment and cost boundaries

The application is simulation-only. No physical network, ROS, PX4 or MAVLink
actuation endpoint exists. Native automatic Vercel deployment is disabled.

## Accepted simulation hosting — 29 October 2026

The accepted application source is `ff493035cbc11a31312f6fae9364825c761b992a`.
Production runs at [drone.onesa.eu](https://drone.onesa.eu), with its authenticated
same-origin API routed to the existing Oracle host. A separate protected staging
frontend and separate API/database retain their data. Production frontend and
backend acceptance followed exact-source CI, immutable tool installation, separate
owner commissioning, actual staging qualification and separate authorization.
See [executed verification](../docs/engineering/verification.md). Later source
commits or PR checks alone do not change that deployed identity.

No paid resource was added. Each API/database pair is capped at 448 MiB; builds
and scans ran off-host. Existing independent workloads were preserved. Encrypted
synthetic staging backups and isolated restore were exercised; off-host ciphertext
integrity was verified without persisting plaintext. Production backup scheduling,
RPO/RTO and real-data retention still need an approved operational policy.

The project-scoped temporary automation credential was revoked after acceptance;
provider absence and rejection were observed with protection settings preserved.
Vercel Hobby commercial-use eligibility remains unresolved; owner selection of the
host did not authorize a paid upgrade or establish commercial eligibility. The
release makes no operational autonomous-delivery or aircraft-certification claim.

The following preparation records describe their stated earlier sources and gates.
They are retained as history, not current release authorization or a rollback runbook.

Owner-selected topology: static React frontend on Vercel, same-origin authenticated
`/api/v1` ingress through separate exact-host Cloudflare tunnels to Oracle, and an
independent PostgreSQL database per environment. `scripts/vercel_package.mjs` creates
source-bound prebuilt output with security headers and explicit API routing before
the SPA fallback. Production and staging cannot share an API origin or database.

### Prevent loss of API ingress on Git-derived Vercel builds

A read-only 21 November 2026 production comparison found that the retained, source-bound
CLI release correctly served `/api/v1/health` and `/api/v1/ready`, while a later Git
`main` deployment serving `drone.onesa.eu` returned Vercel `NOT_FOUND` for both
routes. A green static frontend can therefore mask a completely broken customer API.
The root `frontend/vercel.json` now defines exact-host-only external API rewrites:
`drone.onesa.eu` to `https://drone-api.onesa.eu` and
`drone-staging.onesa.eu` to `https://drone-api-staging.onesa.eu`. No API is
forwarded from a foreign preview alias. The `/api` exception to the SPA fallback
remains enforced, and authentication/session/CSRF decisions remain backend-owned.

The existing prebuilt `@vercel/output` packager and its immutable environment-specific
routes are unchanged. Neither a new Git build nor a passing source test authorizes
production promotion; verify the actual preview route with an anonymous readiness
response, a denied unauthenticated private API, a genuine authenticated browser
session, backend version/identity, separate staging data and a documented rollback.
The currently approved new-spending ceiling is zero; do not upgrade Vercel Hobby
or claim commercial release eligibility while its licensing gate remains open.

The Dockerfile pins the official Python base digest, runs as UID 10001 and the
Compose candidate binds only loopback with read-only filesystem, dropped capabilities,
0.5 CPU, 256 MiB and 64 PIDs. Database/offload execution is capped at four threads and synchronous API work at
eight; async liveness does not wait for a database thread. One API/worker process is mandatory; no distributed
worker lease has been qualified. PostgreSQL pool: 3 connections + 2 overflow with
five-second acquisition timeout. An idle worker closes pooled connections and waits for an authenticated mission
command rather than polling an idle scale-to-zero database. SSE: 32 connections, one snapshot per second,
300-second reconnect window and session revalidation. Telemetry retains the last
600 samples per mission. Audit/mission records are retained; production archival and
privacy retention remain approval items. No deletion worker is enabled for real data.

Apply schema 0001 with a dedicated migrator identity. Runtime startup verifies the
source fingerprint and refuses incompatible migrations. `postgres-roles.sql` provides
a restricted no-login role; provision login secrets externally and test grants.
Use HTTPS and `COOKIE_SECURE=true`; remote database TLS must verify the provider CA.
The application refuses hosted SQLite or insecure hosted session configuration.

## Per-client limits and source identity behind the tunnel

The host's Cloudflare tunnel reaches the API through the loopback port, so every
request arrives from one local peer. Without configuration all callers share that
peer's request and sign-in budgets. Set `DRONE_TRUSTED_PROXY_IPS` to the exact
gateway address of the Compose ingress network; only that peer may name the
caller through `CF-Connecting-IP`, which Cloudflare overwrites at the edge. Any
other peer, a list or an unparseable value keeps the direct peer. Requests that
Vercel forwards are keyed by Vercel's egress address, not the browser.

Images record their source commit in `DRONE_SOURCE_COMMIT`, and
`GET /api/v1/version` returns it (or `unknown` for an unqualified build), so the
serving revision can be compared with the release record without host access.

## Staging and promotion

Use independent dev → staging → main PRs. Hosted Actions have no runtime secrets or
production credentials. Never execute untrusted artifacts on the company host.
Only qualify an immutable reviewed source/image. The copied and independently tested
owner evidence bridge requires a separately commissioned Drone profile, pinned runners,
fresh first-attempt main CI and actual hosted observations. Existing Portal/AI/Robot
permissions are not a Drone release identity. Obtain the protected Onesa release guide
and preserve its source provenance before host operations. A prepared installation
or test fixture never constitutes hosted acceptance.

Private GitHub branch protection readback returned HTTP 403 (current plan limitation).
The aggregate Actions billing readback also lacked the required user scope and
no accessible browser session was available for a read-only alternative. The owner
subsequently confirmed included-only usage with paid overages blocked; hosted
validation was enabled and read back behind `ONESA_PRIVATE_HOSTED_VALIDATION_ENABLED`.
The selected local staging/release bundle location is `local-tools/onesa-drone`.
This does not commission a public hosting project. A skipped job is not
a passing verification. Repository privacy was preserved; no upgrade, public visibility or billing change was
made. Written PR discipline is not native protection. A qualified equivalent release
control or an approved eligible plan is required before production promotion.

## Owner-selected local staging

On 28 October 2026 the owner selected `local-tools/onesa-drone` in the Onesa workspace.
That private, ignored bundle serves the simulation at `http://127.0.0.1:3470` using
the tested `530ef50` application source. Its release manifest binds the source archive,
frontend hashes and immutable API/proxy/database images. Local operator credentials
remain in `private/operator.json`; no password is built into the repository.

From that directory, `python3 stage.py start`, `status` and `stop` manage only the
new local services. Stop preserves their dedicated PostgreSQL volume. All three
services run without root and with read-only root filesystems, bounded memory and
separate runtime/migrator database identities. Database and API have no host ports;
the proxy publishes loopback only. Local HTTP is the explicit development transport
allowance, not evidence for public HTTPS or remote verified database TLS.

Actual staged delivery, browser, runtime-grant and isolated restore checks pass.
The API, patched proxy and nonroot database scans have no HIGH/CRITICAL findings.
The bundle retains failed scan reports and prior manifest provenance. No public
hosting, production identity, DNS, provider rollout or commercial service was created.

## Backup, recovery and rollback

Before hosted release: enable access-controlled encrypted PostgreSQL backups, define
RPO/RTO with the owner, and execute a restore into a new isolated database. Verify
schema fingerprint, tenant counts, audit chain and mission checkpoints before ingress
activation. Never overwrite the current database to demonstrate a restore.

Retain the preceding frontend artifact, backend image digest and compatible schema.
Stop the old simulation worker before starting its replacement. Interrupted execution
resumes from persisted ticks; downtime advances no simulated position. On failure,
restore prior ingress/artifacts with the retained database only if schema-compatible.
Otherwise use the isolated tested restore and obtain explicit recovery authority.
Partial provider rollout and hosted restore are unexecuted gates, not successful tests.

## Cost assessment

No paid cloud resource, AI invocation or subscription was provisioned. Local runtime,
Docker fixtures and repository creation introduced no new paid service. GitHub Actions
must remain within included allowance with paid usage stopped. CI uploads two small,
credential-free component provenance manifests with one-day retention after tests and
scanning pass. Only when the browser suite fails, it also keeps that run's Playwright
traces of the synthetic fixture for seven days. No images or private deployment
bundle enter CI artifacts. See
[GitHub included usage](https://docs.github.com/en/billing/reference/product-usage-included).

The owner explicitly selected DruHustle’s projects after being informed that Vercel Hobby’s
[documented policy](https://vercel.com/docs/plans/hobby) restricts it to personal,
non-commercial use. That selection does not establish commercial-use eligibility;
no paid upgrade, trial or eligibility attestation is authorized. PostgreSQL storage,
backup, egress and compute must fit approved existing capacity/free allowances before
provisioning. No new Neon project or database was created. Hosted monthly cost cannot
be verified until the actual environment and its current allowance/headroom are read
back. The Oracle candidate caps each database at 192 MiB and API at 256 MiB, binds
only loopback, and builds/scans images off-host. It preserves existing workloads,
requires 4 GiB disk and 1 GiB available-memory reserve, and creates no VM, paid backup
service or public listening port. This is a zero-new-spend implementation, not a promise
of zero operating cost. Public commercial launch and hosting-plan suitability remain
separate from a simulation deployment.
