# Dependency provenance and licensing

Application ownership/licensing has not been assigned. Existing notices in installed
packages must be retained. Registry resolutions are exact in the committed lockfiles;
no package lifecycle script runs during frontend install. No external 3D asset is used.

| Direct dependency | Provenance | Published license family |
| --- | --- | --- |
| React / React DOM | npm react, react-dom; facebook/react | MIT |
| Three.js | npm three; mrdoob/three.js | MIT |
| Vite / TypeScript | npm vite, typescript; vitejs/vite, microsoft/TypeScript | MIT / Apache-2.0 |
| Expo WebBrowser 58.1.0 | npm expo-web-browser, expo/expo packages/expo-web-browser. Uses OS authentication sessions for Onesa sign-in. | MIT |
| Playwright / axe | npm @playwright/test, @axe-core/playwright; microsoft/playwright, dequelabs/axe-core | Apache-2.0 / MPL-2.0 (axe core); preserve package-specific notices |
| FastAPI | PyPI fastapi; fastapi/fastapi | MIT |
| Uvicorn / HTTPX | PyPI uvicorn, httpx; encode maintainers | BSD-3-Clause |
| SQLAlchemy | PyPI sqlalchemy; sqlalchemy/sqlalchemy | MIT |
| cryptography 50.0.2 | PyPI cryptography; pyca/cryptography, installed distribution metadata | Apache-2.0 OR BSD-3-Clause; Fernet protects shared account grants and PKCE verifiers at rest |
| cffi 2.1.1 / pycparser 3.1 | Pinned cryptography dependencies; python-cffi/cffi and eliben/pycparser | MIT-0 / BSD-3-Clause, as declared by the installed distributions |
| psycopg / psycopg-binary | PyPI psycopg; psycopg/psycopg | LGPL-3.0 with stated linking exception; review redistribution and bundled libpq/OpenSSL notices |
| Python / Alpine | Official Docker Library Python image, pinned manifest digest | Python PSF and distribution/package-specific licenses |
| pytest / Ruff / pip-audit | PyPI tooling; pytest-dev, astral-sh, pypa | MIT / MIT / Apache-2.0 |

Android builds resolve Gradle artifacts from the repositories the generated project
and React Native/Expo builds declare: Maven Central, Google Maven, the Gradle Plugin
Portal and JitPack, plus the checksum-pinned Foojay settings plugin. Maven Central has
refused hosted runners outright (HTTP 429 on every request). Gradle then stops instead
of trying another repository, and the Plugin Portal redirects every artifact it does
not host to Maven Central as well. `scripts/mobile_release/android-gradle.sh`
therefore probes Maven Central first. Only if it answers 403, 429 or 5xx (or an
operator sets `ONESA_DRONE_MAVEN_CENTRAL_MIRROR=1`) does the build resolve Maven
Central's coordinates from Google's public Maven Central mirror,
`maven-central.storage-download.googleapis.com/maven2`: declared Maven Central
repositories point there, and each settings file asks the mirror before the Plugin
Portal. The pinned Foojay repository still answers first (the mirror does not carry
it), Google Maven and JitPack are unchanged, and the build log says when the mirror
was used. The mirror replicates Maven Central's files; a spot check of the Kotlin
Gradle plugin 2.2.0 metadata was byte-identical.

Review the actual installed metadata and bundled native libraries before distributing
images commercially. This intake is not a legal approval or a new project license.
Dependency audits establish only known advisories at their execution time. The initial
pytest 9.0.2 finding was remediated to 9.0.3. Unused pip/setuptools/wheel are removed
from the runtime image; they remain development tools outside the container.

The original Debian image failed the high/critical runtime gate even after available
updates. The candidate therefore uses a separately qualified official Alpine image;
its scan result must be recorded separately. No scanner ignore or unfixed-vulnerability
filter is used to turn the failed Debian result into a pass.
