import https from "node:https";
import { createRequire } from "node:module";
const portalProxy = createRequire(import.meta.url)(resolve("portal-proxy.cjs"));
import { Readable } from "node:stream";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import {
  readFileSync,
  createReadStream,
  statSync,
  writeFileSync,
} from "node:fs";
import { resolve, extname, sep } from "node:path";
const tls = {
  key: readFileSync("fixture.key"),
  cert: readFileSync("fixture.crt"),
};
const nativeFlows = [];
// Interaction IDs stay in memory only. Persist and expose only numeric counts.
const loadedInteractions = new Map();
let currentInteraction = null;
let unexpectedCredentialRoute = false;
let fixtureExpirations = 0;
let expiredAccountResponses = 0;
let currentExpiryRejected = false;
let verifiedWarmSubjects = 0;
let warmSubjectVerificationFailed = false;
let warmVerificationsPending = 0;
// Verify the warm subject without blocking this process: a synchronous child
// stalls every fixture port, including the test's receipt reads, for as long
// as Python and its two database connections take on a loaded runner.
function verifyWarmSubject(role) {
  return new Promise((done) => {
    let child;
    try {
      child = spawn(process.env.FIXTURE_PYTHON, [process.env.FIXTURE_EXPIRY_SCRIPT, role, "verify"],
        { env: process.env, stdio: "ignore" });
    } catch {
      done(false);
      return;
    }
    const timer = setTimeout(() => child.kill("SIGKILL"), 10000);
    child.once("error", () => {
      clearTimeout(timer);
      done(false);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      done(code === 0 && !signal);
    });
  });
}
// Separate transport observations from the successful authorization audit.
// No URL, request body, header, identity or upstream error is retained.
const nativeStartDiagnostics = {
  version: 1, attempts: 0, responses200: 0, responsesOther2xx: 0,
  responses3xx: 0, responses4xx: 0, responses5xx: 0,
  responsesOther: 0, proxyErrors: 0,
};
function saveNativeStartDiagnostics() {
  if (!process.env.ONESA_NATIVE_START_DIAGNOSTICS_PATH) return;
  writeFileSync(process.env.ONESA_NATIVE_START_DIAGNOSTICS_PATH,
    JSON.stringify(nativeStartDiagnostics), { mode: 0o600 });
}
function recordNativeStart(key) {
  nativeStartDiagnostics[key] = Math.min(999, nativeStartDiagnostics[key] + 1);
  saveNativeStartDiagnostics();
}
saveNativeStartDiagnostics();
const portalBrowserPath = process.env.ONESA_IOS_PORTAL_BROWSER_DIAGNOSTICS_PATH;
// Authorize outcomes are status classes and whole seconds only, so a missing
// redirect separates a slow, failed or unanswered issuer without its URL.
const portalBrowserDiagnostics = {
  version: 2, tlsErrors: 0, closedResponses: 0,
  authorizeRequests: 0, authorizeRedirects: 0,
  authorize2xx: 0, authorize4xx: 0, authorize5xx: 0, authorizeOther: 0,
  authorizeMaxSeconds: 0,
  signInPageRequests: 0, signInPage200: 0,
  accountScriptRequests: 0, accountScript200: 0,
  accountConfigRequests: 0, accountConfig200: 0,
  interactionRequests: 0, interaction200: 0,
};
function savePortalBrowserDiagnostics() {
  if (portalBrowserPath) writeFileSync(portalBrowserPath, JSON.stringify(portalBrowserDiagnostics), { mode: 0o600 });
}
function recordPortalBrowser(key) {
  portalBrowserDiagnostics[key] = Math.min(999, portalBrowserDiagnostics[key] + 1);
  savePortalBrowserDiagnostics();
}
function observePortalBrowserRequest(url, method, response) {
  if (!portalBrowserPath || method !== "GET") return;
  const path = url.pathname;
  const phase = path === "/api/v1/identity/auth" ? "authorize" :
    /^\/account\/sign-in\/[A-Za-z0-9_-]+$/.test(path) ? "signInPage" :
    path === "/assets/account.js" ? "accountScript" :
    path === "/api/v1/account/config" ? "accountConfig" :
    /^\/api\/v1\/account\/interaction\/[A-Za-z0-9_-]+$/.test(path) ? "interaction" : null;
  if (!phase) return;
  recordPortalBrowser(phase + "Requests");
  const started = performance.now();
  const recordAuthorizeSeconds = () => {
    const seconds = Math.min(999, Math.ceil((performance.now() - started) / 1000));
    if (seconds <= portalBrowserDiagnostics.authorizeMaxSeconds) return;
    portalBrowserDiagnostics.authorizeMaxSeconds = seconds;
    savePortalBrowserDiagnostics();
  };
  response.once("finish", () => {
    const status = response.statusCode;
    if (phase === "authorize") {
      recordPortalBrowser(status >= 300 && status < 400 ? "authorizeRedirects" :
        status >= 200 && status < 300 ? "authorize2xx" :
        status >= 400 && status < 500 ? "authorize4xx" :
        status >= 500 && status < 600 ? "authorize5xx" : "authorizeOther");
      recordAuthorizeSeconds();
    } else if (status === 200) recordPortalBrowser(phase + "200");
  });
  response.once("close", () => {
    if (response.writableFinished) return;
    recordPortalBrowser("closedResponses");
    if (phase === "authorize") recordAuthorizeSeconds();
  });
}
savePortalBrowserDiagnostics();
function saveNativeAudit() {
  if (process.env.ONESA_NATIVE_AUDIT_PATH)
    writeFileSync(
      process.env.ONESA_NATIVE_AUDIT_PATH,
      JSON.stringify({
        flows: nativeFlows,
        unexpectedCredentialRoute,
        fixtureExpirations,
        expiredAccountResponses,
        verifiedWarmSubjects,
        warmSubjectVerificationFailed,
      }),
      { mode: 0o600 },
    );
}
function recordNativeCredentialRoute(req, url) {
  if (!process.env.ONESA_NATIVE_AUDIT_PATH || req.method !== "POST") return;
  const match =
    /^\/api\/v1\/account\/interaction\/([A-Za-z0-9_-]+)\/(login|continue)$/.exec(
      url.pathname,
    );
  if (!match) {
    if (!url.pathname.startsWith("/api/v1/account/") || !/\/(login|continue)\/?$/.test(url.pathname)) return;
    unexpectedCredentialRoute = true;
  } else {
    const entry = loadedInteractions.get(match[1]);
    if (!url.search && entry && entry === nativeFlows.at(-1) && match[1] === currentInteraction) {
      entry[match[2] === "login" ? "credentialPosts" : "continuePosts"]++;
    } else unexpectedCredentialRoute = true;
  }
  saveNativeAudit();
}
const listeners = [
  ["127.0.0.1", 54843, 58300],
  ["127.0.0.1", 54844, 58400],
];
// The iOS system browser opens Portal's literal localhost origin and may
// choose ::1. Bind that address explicitly, never a wildcard interface.
if (process.env.ONESA_IOS_PORTAL_IPV6 === "1") listeners.push(["::1", 54843, 58300]);
for (const [host, port, target] of listeners) {
  const server = https
    .createServer(tls, async (req, res) => {
      const url = new URL(req.url, "https://localhost");
      if (port === 54843) observePortalBrowserRequest(url, req.method, res);
      const nativeStart = port === 54844 && req.method === "POST" &&
        url.pathname === "/api/v1/auth/mobile/start";
      const nativeExchange = port === 54844 && req.method === "POST" &&
        url.pathname === "/api/v1/auth/mobile/exchange";
      if (nativeStart) recordNativeStart("attempts");
      if (nativeExchange && nativeFlows.length) {
        nativeFlows.at(-1).exchangeAttempts++;
        saveNativeAudit();
      }
      if (port === 54844 && url.pathname === "/__onesa_fixture/start-receipt") {
        const key = process.env.ONESA_NATIVE_CONTROL_KEY;
        if (!process.env.ONESA_NATIVE_AUDIT_PATH || !key || req.method !== "GET" ||
            req.headers["x-onesa-fixture-control"] !== key || url.search ||
            Number(req.headers["content-length"] || 0) !== 0 || req.headers["transfer-encoding"]) {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify({ attempts: nativeStartDiagnostics.attempts }));
        return;
      }
      if (port === 54844 && url.pathname === "/__onesa_fixture/page-receipt") {
        // The private iOS test waits on this count over HTTP, so it leaves
        // WebKit's accessibility tree alone while the system browser loads.
        const key = process.env.ONESA_NATIVE_CONTROL_KEY;
        if (!portalBrowserPath || !key || req.method !== "GET" ||
            req.headers["x-onesa-fixture-control"] !== key || url.search ||
            Number(req.headers["content-length"] || 0) !== 0 || req.headers["transfer-encoding"]) {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        // Exchanges show that the browser returned to the app with a code, as a
        // warm sign-in does when Portal reuses its session without a page.
        const exchanges = Math.min(999, nativeFlows.reduce((sum, flow) => sum + flow.exchangeAttempts, 0));
        res.end(JSON.stringify({ interactions: portalBrowserDiagnostics.interaction200, exchanges }));
        return;
      }
      if (port === 54844 && url.pathname === "/__onesa_fixture/credential-receipt") {
        // The private native test reads only the current cold flow's count.
        // The browser and product do not receive the fixture control key.
        const roles = { 1: "member", 3: "admin" };
        const role = roles[nativeFlows.length];
        const key = process.env.ONESA_NATIVE_CONTROL_KEY;
        if (!process.env.ONESA_NATIVE_AUDIT_PATH || !key || !role ||
            req.method !== "GET" || req.headers["x-onesa-fixture-control"] !== key ||
            req.headers["x-onesa-fixture-role"] !== role || url.search ||
            Number(req.headers["content-length"] || 0) !== 0 || req.headers["transfer-encoding"]) {
          res.writeHead(404).end();
          return;
        }
        if (unexpectedCredentialRoute) {
          res.writeHead(409).end();
          return;
        }
        if (!currentInteraction) {
          res.writeHead(412).end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify({ credentialPosts: nativeFlows.at(-1).credentialPosts }));
        return;
      }
      if (
        port === 54844 &&
        url.pathname === "/__onesa_fixture/expire-product-session"
      ) {
        const key = process.env.ONESA_NATIVE_CONTROL_KEY;
        const role = req.headers["x-onesa-fixture-role"];
        if (
          !key ||
          fixtureExpirations >= 2 ||
          req.method !== "POST" ||
          req.headers["x-onesa-fixture-control"] !== key ||
          role !== ["member", "admin"][fixtureExpirations] ||
          Number(req.headers["content-length"] || 0) !== 0 ||
          req.headers["transfer-encoding"]
        ) {
          res.writeHead(404).end();
          return;
        }
        const expiry = spawnSync(
          process.env.FIXTURE_PYTHON,
          [process.env.FIXTURE_EXPIRY_SCRIPT, role, "expire"],
          {
            env: process.env,
            encoding: "utf8",
            timeout: 10000,
            maxBuffer: 4096,
          },
        );
        if (expiry.status !== 0) {
          res.writeHead(409).end('{"error":"fixture-session-expiry-refused"}');
          return;
        }
        fixtureExpirations++;
        currentExpiryRejected = false;
        saveNativeAudit();
        res.setHeader("content-type", "application/json");
        res.writeHead(200).end(expiry.stdout);
        return;
      }
      if (port === 54843) recordNativeCredentialRoute(req, url);
      if (port === 54843 && !url.pathname.startsWith("/api/")) {
        if (
          url.pathname === "/assets/account.js" ||
          url.pathname === "/assets/account.css"
        ) {
          const css = url.pathname.endsWith(".css");
          res.setHeader(
            "content-type",
            css ? "text/css" : "application/javascript",
          );
          createReadStream(css ? "account.css" : "account.js").pipe(res);
          return;
        }
        res.setHeader("Content-Type", "text/html");
        res.end(
          '<!doctype html><html lang="en" data-onesa-product="company"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/assets/account.css"></head><body><main id="root"></main><script src="/assets/account.js"></script></body></html>',
        );
        return;
      }
      if (port === 54843) {
        const origin = process.env.PUBLIC_ORIGIN,
          nextUrl = new URL(req.url, origin);
        const headers = new Headers(req.headers);
        const body = ["GET", "HEAD"].includes(req.method)
          ? undefined
          : Readable.toWeb(req);
        const request = new Request(nextUrl, {
          headers,
          method: req.method,
          body,
          ...(body ? { duplex: "half" } : {}),
        });
        request.nextUrl = nextUrl;
        const dest = await portalProxy[req.method](request, {
          params: Promise.resolve({
            path: nextUrl.pathname.split("/").slice(3),
          }),
        });
        if (process.env.ONESA_NATIVE_AUDIT_PATH && req.method === "GET" && dest.status === 200) {
          const interaction = /^\/api\/v1\/account\/interaction\/([A-Za-z0-9_-]+)$/.exec(url.pathname);
          const flow = nativeFlows.at(-1);
          if (interaction && flow) {
            const uid = interaction[1];
            if (!loadedInteractions.has(uid)) loadedInteractions.set(uid, flow);
            if (loadedInteractions.get(uid) === flow) {
              if (currentInteraction && currentInteraction !== uid) {
                unexpectedCredentialRoute = true;
                saveNativeAudit();
              } else currentInteraction = uid;
            }
          }
        }
        for (const [key, value] of dest.headers)
          if (key !== "set-cookie") res.setHeader(key, value);
        const cookies = dest.headers.getSetCookie();
        if (cookies.length) res.setHeader("set-cookie", cookies);
        res.writeHead(dest.status);
        if (dest.body) Readable.fromWeb(dest.body).pipe(res);
        else res.end();
        return;
      }
      if (port === 54844 && !url.pathname.startsWith("/api/")) {
        const base = process.env.STATIC;
        let file = resolve(base, "." + decodeURIComponent(url.pathname));
        if (file !== base && !file.startsWith(base + sep)) {
          res.writeHead(400).end();
          return;
        }
        try {
          if (!statSync(file).isFile()) file = resolve(base, "index.html");
        } catch {
          file = resolve(base, "index.html");
        }
        const mime = {
          ".html": "text/html",
          ".js": "application/javascript",
          ".css": "text/css",
          ".svg": "image/svg+xml",
          ".png": "image/png",
          ".webp": "image/webp",
          ".glb": "model/gltf-binary",
        };
        res.setHeader(
          "Content-Type",
          mime[extname(file)] || "application/octet-stream",
        );
        createReadStream(file).pipe(res);
        return;
      }
      const proxy = http.request(
        {
          hostname: "127.0.0.1",
          port: target,
          path: req.url,
          method: req.method,
          headers: {
            ...req.headers,
            ...(port === 54843
              ? { "x-portal-proxy-key": process.env.PORTAL_PROXY }
              : {}),
            "x-forwarded-proto": "https",
          },
        },
        (remote) => {
          if (nativeExchange && nativeFlows.length) {
            const status = remote.statusCode;
            const flow = nativeFlows.at(-1);
            const key = status === 200 ? "exchange200" :
              status >= 400 && status < 500 ? "exchange4xx" :
              status >= 500 && status < 600 ? "exchange5xx" : "exchangeOther";
            flow[key]++;
            saveNativeAudit();
          }
          if (nativeStart) {
            const status = remote.statusCode;
            recordNativeStart(status === 200 ? "responses200" :
              status >= 200 && status < 300 ? "responsesOther2xx" :
              status >= 300 && status < 400 ? "responses3xx" :
              status >= 400 && status < 500 ? "responses4xx" :
              status >= 500 && status < 600 ? "responses5xx" : "responsesOther");
          }
          if (
            port === 54844 &&
            req.method === "POST" &&
            url.pathname === "/api/v1/auth/mobile/start" &&
            remote.statusCode === 200 &&
            process.env.ONESA_NATIVE_AUDIT_PATH
          ) {
            nativeFlows.push({
              credentialPosts: 0,
              continuePosts: 0,
              exchangeAttempts: 0,
              exchange200: 0,
              exchange4xx: 0,
              exchange5xx: 0,
              exchangeOther: 0,
            });
            currentInteraction = null;
            saveNativeAudit();
          }
          if (
            port === 54844 &&
            req.method === "GET" &&
            url.pathname === "/api/v1/auth/mobile/account" &&
            remote.statusCode === 401 &&
            fixtureExpirations > 0
          ) {
            expiredAccountResponses++;
            currentExpiryRejected = true;
            saveNativeAudit();
          }
          res.on("close", () => remote.destroy());
          const forward = () => {
            if (res.destroyed) return;
            res.writeHead(remote.statusCode, remote.headers);
            remote.pipe(res);
          };
          if (
            port === 54844 &&
            req.method === "POST" &&
            url.pathname === "/api/v1/auth/mobile/exchange" &&
            remote.statusCode === 200 &&
            fixtureExpirations > verifiedWarmSubjects + warmVerificationsPending
          ) {
            // Hold only this response until the new session's subject is
            // checked, so the app makes no further request meanwhile.
            const expiredBefore = currentExpiryRejected;
            warmVerificationsPending++;
            verifyWarmSubject(["member", "admin"][fixtureExpirations - 1]).then((verified) => {
              warmVerificationsPending--;
              if (expiredBefore && verified) verifiedWarmSubjects++;
              else warmSubjectVerificationFailed = true;
              saveNativeAudit();
              forward();
            });
            return;
          }
          forward();
        },
      );
      proxy.on("error", () => {
        if (nativeStart) recordNativeStart("proxyErrors");
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      req.pipe(proxy);
    });
  if (port === 54843 && portalBrowserPath) {
    server.on("tlsClientError", (error) => {
      // The host's TCP readiness probe closes without starting TLS.
      if (/^ERR_(?:SSL|TLS)_/.test(error.code ?? "")) recordPortalBrowser("tlsErrors");
    });
  }
  server.listen(port, host);
}
