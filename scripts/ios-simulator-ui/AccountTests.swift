import Security
import XCTest

// Flush each public diagnostic at once. If the test runner is killed or crashes,
// buffered lines would be lost and the last recorded step would be misleading.
private func publish(_ line: String) {
    print(line)
    fflush(stdout)
}

// The receipt client belongs only to the XCTest bundle. Safari and the
// installed product still validate the fixture through the simulator keychain.
private final class FixtureSessionDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let caDER: Data
    private let scenario: String

    init(caDER: Data, scenario: String) {
        self.caDER = caDER
        self.scenario = scenario
    }

    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              space.host == "127.0.0.1", space.port == 54844,
              let trust = space.serverTrust else {
            publish("ONESA_ACCOUNT_FIXTURE_TLS \(scenario):unexpected-challenge")
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        // A trust evaluation that never returns leaves "evaluating" without a
        // verdict; the read's own deadline still ends the wait.
        publish("ONESA_ACCOUNT_FIXTURE_TLS \(scenario):evaluating")
        guard let ca = SecCertificateCreateWithData(nil, caDER as CFData),
              SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, "127.0.0.1" as CFString)) == errSecSuccess,
              SecTrustSetAnchorCertificates(trust, [ca] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
              SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess,
              SecTrustEvaluateWithError(trust, nil) else {
            publish("ONESA_ACCOUNT_FIXTURE_TLS \(scenario):rejected")
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        publish("ONESA_ACCOUNT_FIXTURE_TLS \(scenario):verified")
        completionHandler(.useCredential, URLCredential(trust: trust))
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        // The fixture control key is valid only on the original HTTPS origin.
        completionHandler(nil)
    }
}

private let cfNetworkErrorDomain = kCFErrorDomainCFNetwork as String

private func fixtureErrorCode(_ error: Error) -> String {
    // Swift task cancellation is not a transport failure; name it separately.
    if error is CancellationError { return "cancellation:0" }
    let error = error as NSError
    switch error.domain {
    case NSURLErrorDomain where (-3000 ... -1).contains(error.code): return "url:\(error.code)"
    case NSPOSIXErrorDomain where (1 ... 255).contains(error.code): return "posix:\(error.code)"
    case NSOSStatusErrorDomain where (-100_000 ... -1).contains(error.code): return "osstatus:\(error.code)"
    case cfNetworkErrorDomain where (-100_000 ... 1_000).contains(error.code): return "cfnetwork:\(error.code)"
    case NSCocoaErrorDomain where (0 ... 99_999).contains(error.code): return "cocoa:\(error.code)"
    default: return "other:0"
    }
}

// The read's deadline is independent of URLSession and its delegate queue, so
// a stalled TLS handshake or trust evaluation cannot hold the test silently.
private struct FixtureReadDeadline: Error {}

private struct PortalReceipt {
    let pages: Int
    let exchanges: Int
}

private final class FixtureReadResult: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<(Data, URLResponse), Error>?

    init(_ continuation: CheckedContinuation<(Data, URLResponse), Error>) {
        self.continuation = continuation
    }

    // Deliver only the first outcome; report whether this call delivered it.
    func finish(_ result: Result<(Data, URLResponse), Error>) -> Bool {
        lock.lock()
        let pending = continuation
        continuation = nil
        lock.unlock()
        pending?.resume(with: result)
        return pending != nil
    }
}

final class AccountTests: XCTestCase {
    @MainActor private lazy var app = XCUIApplication()
    @MainActor private lazy var safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    @MainActor private lazy var authSheet = XCUIApplication(bundleIdentifier: "com.apple.SafariViewService")
    @MainActor private lazy var springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    private var scenario = ""
    private var started = Date()

    // XCTest reports "Timed out while evaluating UI query" when the simulator is
    // too busy to answer one accessibility snapshot. On hosted runners that has
    // happened while a freshly launched app rendered its first screen, and the
    // same wait then found the screen. Tolerate up to three such stalls per test
    // without using up the wait they interrupted. Every wait must still observe
    // its expected state, and every other issue is recorded as before.
    //
    // A wait's predicate only reads element state; none contains an assertion.
    // While a freshly launched React Native screen replaces its views, XCTest
    // can also record "Failed to get matching snapshot" or a hittability or
    // hit-point issue from inside such a read, even though the next poll finds
    // the element. Treat up to six such issues per test, raised while a
    // predicate is being evaluated, as "not yet" for that poll. The wait must
    // still observe its state before its deadline, or its own assertion fails.
    // Issues raised outside a predicate, and runtime warnings, are recorded as before.
    private let stallLock = NSLock()
    private var stalls = 0
    private var pollDepth = 0
    private var pollIssues = 0
    private var toleratedQueries: Int {
        stallLock.lock()
        defer { stallLock.unlock() }
        return stalls + pollIssues
    }

    // Kinds XCTest raises from an element read. Every other kind is recorded.
    private static let pollTolerable: Set<String> = [
        "ui-query-timeout", "snapshot-failed", "hit-point-unavailable", "element-not-found", "assertion", "automation"
    ]

    override func record(_ issue: XCTIssue) {
        let text = issue.compactDescription + " " + (issue.detailedDescription ?? "")
        let kind: String
        if text.contains("Timed out while evaluating UI query") {
            kind = "ui-query-timeout"
        } else if text.contains("Failed to get matching snapshot") {
            kind = "snapshot-failed"
        } else if text.localizedCaseInsensitiveContains("hittab") || text.localizedCaseInsensitiveContains("hit point") ||
                    text.localizedCaseInsensitiveContains("activation point") {
            kind = "hit-point-unavailable"
        } else if text.contains("No matches found") || text.contains("Unable to find") {
            kind = "element-not-found"
        } else {
            // Fixed names for XCTest's issue types; 102 and 103 are its runtime
            // and UI automation issues. Never publish the issue's own text.
            let kinds: [Int: String] = [0: "assertion", 1: "thrown", 2: "exception", 4: "system",
                                        102: "runtime", 103: "automation"]
            kind = kinds[issue.type.rawValue] ?? "other"
        }
        var stalled = false
        var polled = false
        stallLock.lock()
        if kind == "ui-query-timeout" && stalls < 3 {
            stalls += 1
            stalled = true
        } else if pollDepth > 0 && pollIssues < 6 && Self.pollTolerable.contains(kind) {
            pollIssues += 1
            polled = true
        }
        stallLock.unlock()
        let tolerated = stalled || polled
        publish("ONESA_ACCOUNT_ISSUE \(scenario):\(kind):\(tolerated ? "tolerated" : "recorded")")
        if tolerated {
            checkpoint(stalled ? "ui-query-stalled" : "poll-issue-tolerated")
            return
        }
        super.record(issue)
    }

    // Evaluate one read-only element check. An element-read issue tolerated
    // above makes this read false; the caller decides what false means.
    @MainActor private func probe(_ check: () -> Bool) -> Bool {
        stallLock.lock()
        pollDepth += 1
        stallLock.unlock()
        defer {
            stallLock.lock()
            pollDepth -= 1
            stallLock.unlock()
        }
        let issuesBefore = toleratedQueries
        let result = check()
        return result && toleratedQueries == issuesBefore
    }

    private enum BrowserOwner: String {
        case product, safari, authentication, springboard, none
    }

    private enum BrowserObservation: String {
        case state, consent, touch, navigation, query, webviews, heading, remember, cancel
    }

    // Only fixed names and bounded integers are public diagnostics. These
    // observations reuse the existing queries; never export AX labels, values,
    // URLs, hierarchies, screenshots or a platform error description.
    private func observe(_ event: BrowserObservation, owner: BrowserOwner, value: Int) {
        print("ONESA_ACCOUNT_UI \(scenario):\(event.rawValue):\(owner.rawValue):\(min(8, max(0, value)))")
    }

    @MainActor private func ownerName(_ surface: XCUIElement) -> BrowserOwner {
        if surface === app { return .product }
        if surface === authSheet { return .authentication }
        if surface === safari { return .safari }
        if surface === springboard { return .springboard }
        return .none
    }

    @MainActor private func navigation(_ phase: Int) {
        observe(.navigation, owner: .none, value: phase)
        for owner in [app, authSheet, safari, springboard] {
            observe(.state, owner: ownerName(owner), value: Int(owner.state.rawValue))
        }
    }

    @MainActor private var browserOwners: [XCUIApplication] {
        var owners: [XCUIApplication] = []
        // The authentication service can remain embedded in the foreground
        // product while XCTest reports its own process in the background.
        if [.runningForeground, .runningBackground].contains(authSheet.state) { owners.append(authSheet) }
        if safari.state == .runningForeground { owners.append(safari) }
        if app.state == .runningForeground { owners.append(app) }
        return owners
    }

    @MainActor private func issuerFormContext(_ surface: XCUIElement) -> Bool {
        guard [.runningForeground, .runningBackground].contains(authSheet.state) ||
                safari.state == .runningForeground, surface.webViews.count > 0 else { return false }
        let nodes = surface.descendants(matching: .any)
        func landmark(_ event: BrowserObservation, _ found: Bool) -> Bool {
            observe(event, owner: ownerName(surface), value: found ? 1 : 0)
            return found
        }
        return landmark(.heading, nodes["Sign in to Onesa"].firstMatch.exists) &&
            landmark(.remember, nodes["Remember this browser"].firstMatch.exists) &&
            landmark(.cancel, surface.buttons["Cancel sign-in"].firstMatch.exists || surface.links["Cancel sign-in"].firstMatch.exists)
    }

    private func checkpoint(_ phase: String) {
        publish("ONESA_ACCOUNT_CHECKPOINT \(scenario):\(phase)")
        // Whole seconds since the test method started, to separate slow from stalled steps.
        let seconds = min(99_999, max(0, Int(Date().timeIntervalSince(started))))
        publish("ONESA_ACCOUNT_CHECKPOINT_AT \(scenario):\(phase):\(seconds)")
    }

    @MainActor private func signInGeometry(_ stage: String) {
        let button = app.buttons["Sign in with Onesa"]
        guard button.exists else { return }
        let frame = button.frame
        let window = app.frame
        let values: [String: Any] = [
            "x": frame.origin.x, "y": frame.origin.y,
            "width": frame.width, "height": frame.height,
            "exists": button.exists, "enabled": button.isEnabled, "hittable": button.isHittable,
            "centerInWindow": window.contains(CGPoint(x: frame.midX, y: frame.midY))
        ]
        if JSONSerialization.isValidJSONObject(values),
           let data = try? JSONSerialization.data(withJSONObject: values, options: [.sortedKeys]),
           let text = String(data: data, encoding: .utf8) {
            print("ONESA_ACCOUNT_BUTTON \(scenario):\(stage):\(text)")
        }
    }

    @MainActor private func browserFailureState() {
        // Only fixed state names leave the private XCTest log. Never print an
        // element label/value, URL, hierarchy, error description or screenshot.
        // Preserve the failed wait even if a diagnostic OS query also fails.
        checkpoint("browser-wait-failed")
        navigation(3)
        func observed(_ name: String, _ present: Bool) {
            if present { print("ONESA_ACCOUNT_STATE \(scenario):\(name)") }
        }
        signInGeometry("failure")
        observed("app-foreground", app.state == .runningForeground)
        observed("safari-foreground", safari.state == .runningForeground)
        observed("auth-sheet-foreground", authSheet.state == .runningForeground)
        let consentPresent = browserConsentAlert() != nil
        observed("consent-continue-visible", consentPresent)
        let signIn = app.buttons["Sign in with Onesa"]
        observed("sign-in-enabled", signIn.exists && signIn.isEnabled)
        observed("sign-in-disabled", signIn.exists && !signIn.isEnabled)
        observed("contacting-visible", app.staticTexts["Contacting Onesa…"].exists)
        observed("service-unavailable-visible", app.staticTexts["Drone account service is unavailable. Try again when connected."].exists)
        observed("session-rejected-visible", app.staticTexts["Your Onesa session or workspace access has changed. Sign in again."].exists)
        observed("cancelled-visible", app.staticTexts["Sign-in was cancelled. You can start again."].exists)
        observed("interrupted-visible", app.staticTexts["Sign-in was interrupted. Start again."].exists)
        observed("callback-unconfirmed-visible", app.staticTexts["Sign-in could not be confirmed. Start again."].exists)
        observed("invalid-start-visible", app.staticTexts["Invalid sign-in response."].exists)
        observed("invalid-account-visible", app.staticTexts["Invalid account response."].exists)
        observed("reconnect-visible", app.staticTexts["Reconnect to verify your Onesa account, or sign out to use the device planner."].exists)
        // The app's fixed notices for a session it could not establish or keep,
        // and for a network, timeout or unexpected failure it must not show raw.
        // Which screen or overlay holds the app: its account panel, the planner,
        // a system prompt or alert, or a React Native development error overlay.
        observed("account-heading-visible", app.staticTexts["Onesa account"].exists)
        observed("planner-account-entry-visible", app.buttons["Onesa account"].exists)
        observed("open-planner-visible", app.buttons["Open my field planner"].exists)
        observed("app-alert-visible", app.alerts.firstMatch.exists)
        observed("app-sheet-visible", app.sheets.firstMatch.exists)
        observed("springboard-alert-visible", springboard.alerts.firstMatch.exists)
        observed("password-save-visible", passwordSavePrompt() != nil)
        observed("dev-error-overlay-visible", app.staticTexts.matching(NSPredicate(
            format: "label IN %@", ["Render Error", "Uncaught Error", "Console Error", "Syntax Error"])).firstMatch.exists)
        observed("session-establish-failed-visible", app.staticTexts["Drone could not establish a session."].exists)
        observed("session-store-failed-visible", app.staticTexts["This device could not keep your Onesa sign-in. Sign in again."].exists)
        observed("account-timeout-visible", app.staticTexts["Onesa did not answer in time. Try again."].exists)
        observed("account-unexpected-visible", app.staticTexts["The Onesa account action did not complete. Try again."].exists)
        observed("network-failure-visible", app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", "Network request failed")).firstMatch.exists)
        observed("timeout-failure-visible", app.staticTexts.matching(NSPredicate(format: "label ==[c] %@ OR label CONTAINS[c] %@ OR label CONTAINS[c] %@", "Aborted", "timed out", "timeout")).firstMatch.exists)
        observed("tls-failure-visible", app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@ OR label CONTAINS[c] %@ OR label CONTAINS[c] %@", "SSL", "certificate", "secure connection")).firstMatch.exists)
        // A visible OS consent prompt already explains why the browser is not
        // ready. Querying its covered WebView can itself fail in XCTest and
        // obscure the original assertion. Keep that assertion and its evidence.
        if consentPresent { return }
        observed("app-webview-visible", app.state == .runningForeground && app.webViews.firstMatch.exists)
        observed("browser-webview-visible", [authSheet, safari].contains {
            $0.state == .runningForeground && $0.webViews.firstMatch.exists
        })
        observed("email-field-visible", inSheet("Email address") != nil)
        observed("issuer-form-context-visible", browserOwners.contains { issuerFormContext($0) })
        observed("browser-text-field-visible", browserOwners.contains { $0.textFields.firstMatch.exists })
        observed("portal-loading-visible", browserOwners.contains { $0.staticTexts["Please wait…"].exists })
        observed("portal-sign-in-visible", browserOwners.contains { $0.descendants(matching: .any)["Sign in to Onesa"].firstMatch.exists })
        observed("portal-unavailable-visible", browserOwners.contains { $0.staticTexts["Shared sign-in is being prepared"].exists })
        // Fixed error texts from the Portal issuer and its API proxy, matched by
        // presence only: a protocol rejection, a backend that did not answer in
        // time, or a redirect the proxy refused to forward.
        func browserText(_ text: String) -> Bool {
            browserOwners.contains {
                $0.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch.exists
            }
        }
        observed("portal-protocol-error-visible", browserText("Onesa sign-in could not be completed"))
        observed("portal-proxy-unavailable-visible", browserText("Service temporarily unavailable"))
        observed("portal-redirect-rejected-visible", browserText("Sign-in could not be completed"))
        observed("browser-trust-error-visible", browserOwners.contains {
            $0.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@ OR label CONTAINS[c] %@",
                                              "connection is not private", "certificate for this server")).firstMatch.exists
        })
        observed("browser-network-error-visible", browserOwners.contains {
            $0.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@ OR label CONTAINS[c] %@ OR label CONTAINS[c] %@",
                                              "Safari cannot open the page", "could not connect to the server", "server stopped responding")).firstMatch.exists
        })
    }

    @MainActor private func waitFor(_ check: () -> Bool, seconds: TimeInterval = 45) -> Bool {
        var deadline = Date().addingTimeInterval(seconds)
        repeat {
            let issuesBefore = toleratedQueries
            let began = Date()
            if probe(check) { return true }
            // A tolerated query stall or element-read issue does not use up this wait.
            if toleratedQueries != issuesBefore { deadline.addTimeInterval(Date().timeIntervalSince(began)) }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        } while Date() < deadline
        return false
    }

    // iOS's offer to keep a password just submitted in the sign-in sheet: a
    // "Not Now" action beside password wording. Returns that decline action.
    // The product shows neither, so no product control can match.
    @MainActor private func passwordSavePrompt() -> XCUIElement? {
        let wording = NSPredicate(format: "label CONTAINS[c] %@", "password")
        for owner in [app, springboard, authSheet] where owner.state != .notRunning {
            let notNow = owner.buttons["Not Now"].firstMatch
            guard notNow.exists,
                  owner.buttons.matching(wording).firstMatch.exists ||
                    owner.staticTexts.matching(wording).firstMatch.exists else { continue }
            return notNow
        }
        return nil
    }

    @MainActor private func browserConsentAlert() -> XCUIElement? {
        let title = NSPredicate(format: "label CONTAINS[c] %@ AND label CONTAINS[c] %@", "localhost", "sign in")
        for owner in [springboard, app] {
            let alert = owner.alerts.firstMatch
            guard alert.exists, title.evaluate(with: alert) || alert.staticTexts.matching(title).firstMatch.exists else { continue }
            observe(.consent, owner: ownerName(owner), value: 1)
            return alert
        }
        observe(.consent, owner: .none, value: 0)
        return nil
    }

    @MainActor private func browserConsent() -> XCUIElement? {
        guard let alert = browserConsentAlert() else { return nil }
        let button = alert.buttons["Continue"].firstMatch
        guard button.exists, button.isEnabled, button.isHittable,
              !button.frame.isEmpty, alert.frame.contains(button.frame) else { return nil }
        return button
    }

    @MainActor private func tapBrowserConsent() -> Bool {
        // Reacquire the exact OS alert for every tap. XCTest can report a valid
        // Continue control while its activation point does not dismiss it.
        // Use only its live visible frame through the foreground application.
        guard let button = browserConsent(),
              let foreground = [app, springboard].first(where: { $0.state == .runningForeground }) else { return false }
        let frame = button.frame
        let window = foreground.frame
        guard [frame.minX, frame.minY, frame.width, frame.height].allSatisfy({ $0.isFinite }),
              !frame.isEmpty, window.contains(frame) else { return false }
        navigation(1)
        observe(.touch, owner: ownerName(foreground), value: 0)
        foreground.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: frame.midX - window.minX, dy: frame.midY - window.minY)).tap()
        observe(.touch, owner: ownerName(foreground), value: 1)
        return true
    }

    @MainActor private func awaitBrowser(pageServed: (() async throws -> String?)? = nil,
                                         _ ready: @escaping () -> Bool) async throws -> Bool {
        navigation(0)
        var consentVisible = false
        let presented = {
            if self.browserConsentAlert() != nil {
                consentVisible = true
                return true
            }
            let pageReady = ready()
            // The consent can appear during a slow WebKit accessibility query.
            // Recheck it before returning readiness or a timed-out snapshot.
            consentVisible = self.browserConsentAlert() != nil
            return consentVisible || pageReady
        }
        guard waitFor(presented) || presented() else { return false }
        guard consentVisible else { return true }
        // SpringBoard may publish the alert before its exact Continue button
        // is actionable. Delay WebKit inspection until the OS prompt clears.
        guard waitFor({ self.tapBrowserConsent() }, seconds: 10) else { return false }
        checkpoint("consent-tapped")
        if !waitFor({ self.browserConsentAlert() == nil }, seconds: 5), browserConsentAlert() != nil {
            // At most one retry of the still-present, semantically verified OS
            // consent. Never repeat the product's authorization request.
            guard tapBrowserConsent() else { return false }
            checkpoint("consent-retried")
        }
        guard waitFor({ self.browserConsentAlert() == nil }, seconds: 10) else { return false }
        checkpoint("consent-dismissed")
        navigation(2)
        if let pageServed {
            // Leave the system browser alone until the fixture has served
            // Portal's page (or the app has exchanged a code), then inspect.
            guard let served = try await pageServed() else {
                checkpoint("portal-page-not-served")
                return false
            }
            checkpoint(served)
        }
        return waitFor(ready)
    }

    @MainActor private func field(_ label: String, in web: XCUIElement) -> XCUIElement {
        let fields = label == "Password" ? web.secureTextFields : web.textFields
        if web is XCUIApplication {
            let exact = fields.matching(NSPredicate(format: "label == %@", label))
            if exact.count == 1 { return exact.firstMatch }
            // WebKit can expose the HTML label as a neighbouring text node.
            // Never use an unnamed control outside the verified issuer form,
            // or choose an ambiguous input of the same type.
            guard issuerFormContext(web) else { return exact.firstMatch }
            if ["Email address", "Password"].contains(label), fields.count == 1 { return fields.firstMatch }
            if label == "Email address", ["member", "admin"].contains(String(scenario.split(separator: ":").first ?? "")) {
                // MFA adds another text input. The email already entered must
                // still be uniquely identifiable by its exact fixture value.
                let address = String(scenario.split(separator: ":")[0]) + "@example.test"
                let entered = fields.matching(NSPredicate(format: "value == %@", address))
                if entered.count == 1 { return entered.firstMatch }
            }
            return exact.firstMatch
        }
        let named = fields[label]
        return named.exists ? named : fields.matching(NSPredicate(format: "label CONTAINS[c] %@", label)).firstMatch
    }

    @MainActor private func enter(_ value: String, into label: String, in web: XCUIElement) throws {
        var acceptedTutorial = false
        @MainActor func keyboardReady() -> Bool {
            let owners = browserOwners + [springboard]
            for surface in owners {
                let tutorial = surface.descendants(matching: .any)["UIContinuousPathIntroductionView"].firstMatch
                guard tutorial.exists else { continue }
                let explanation = surface.staticTexts["Speed up your typing by sliding your finger across the letters to compose a word."].firstMatch
                if !acceptedTutorial && explanation.exists {
                    let buttons = surface.buttons.matching(NSPredicate(format: "label == %@", "Continue")).allElementsBoundByIndex
                    if let button = buttons.first(where: { $0.isHittable && $0.frame.minY >= explanation.frame.maxY &&
                        tutorial.frame.intersects($0.frame) }) {
                        button.tap()
                        acceptedTutorial = true
                    }
                }
                return false
            }
            return owners.contains { $0.keyboards.firstMatch.exists }
        }
        let input = field(label, in: web)
        let editable = waitFor({ input.exists && input.isEnabled &&
            (input.isHittable || (web is XCUIApplication && self.issuerFormContext(web) &&
                                  !input.frame.intersection(self.app.frame).isEmpty)) }, seconds: 15)
        _ = try XCTUnwrap(editable ? true : nil, "Browser input is editable")
        if input.isHittable {
            input.tap()
        } else {
            let visible = input.frame.intersection(app.frame)
            let point = CGVector(dx: visible.midX - app.frame.minX, dy: visible.midY - app.frame.minY)
            app.coordinate(withNormalizedOffset: .zero).withOffset(point).tap()
        }
        if !waitFor(keyboardReady, seconds: 6), input.exists && input.isEnabled && input.isHittable {
            // A newly presented WebKit field can appear before its first tap
            // gives the software keyboard focus. This repeat only focuses it.
            let visible = web.frame.intersection(input.frame)
            if web is XCUIApplication {
                input.tap()
            } else if !visible.isEmpty {
                let offset = CGVector(dx: visible.midX - web.frame.minX, dy: visible.midY - web.frame.minY)
                web.coordinate(withNormalizedOffset: .zero).withOffset(offset).tap()
            }
        }
        let ready = waitFor(keyboardReady, seconds: 10)
        if !ready { browserFailureState() }
        // A focused descendant receives real OS typing. Verify privately that
        // the intended field received it before entering another value.
        let typingTarget = web is XCUIApplication ? input : web
        let keyboardTarget = try XCTUnwrap(ready ? typingTarget : nil, "Browser keyboard is ready for input")
        // Complete each native key event before the next. Bulk WebKit typing
        // can drop characters; a mismatched value must never be submitted.
        for character in value { keyboardTarget.typeText(String(character)) }
        let received = waitFor({
            let current = self.field(label, in: web)
            guard let actual = current.value as? String else { return false }
            if label == "Password" {
                return current.elementType == .secureTextField && actual.count == value.count &&
                    actual.allSatisfy { $0 == "•" || $0 == "●" }
            }
            return actual == value
        }, seconds: 5)
        _ = try XCTUnwrap(received ? true : nil, "Named browser input received the fixture value")
    }

    @MainActor private func dismissNativeKeyboard() throws {
        var doneTyping: XCUIElement?
        XCTAssertTrue(waitFor({
            for surface in browserOwners {
                let done = surface.buttons["Done"].firstMatch
                if done.exists && done.isHittable { doneTyping = done; return true }
            }
            return false
        }, seconds: 10), "Native browser Done control")
        try XCTUnwrap(doneTyping).tap()
        XCTAssertTrue(waitFor({
            self.browserOwners.allSatisfy { !$0.keyboards.firstMatch.exists }
        }, seconds: 10), "Native keyboard dismissed before form action")
    }

    @MainActor private func fixtureData(for request: URLRequest) async throws -> (Data, URLResponse) {
        let anchor = try XCTUnwrap(
            ProcessInfo.processInfo.environment["ONESA_FIXTURE_CA_DER"].flatMap { Data(base64Encoded: $0) },
            "Disposable fixture CA is available to XCTest"
        )
        // Receipt reads are idempotent GETs. Hosted simulators have failed a
        // loopback read with a transient CFNetwork error and have stalled the
        // first read of a run with no error at all. Each attempt therefore has
        // its own deadline, and a GET retries a timeout, deadline, connection or
        // unclassified failure with a fresh session for up to 60 seconds. Never
        // repeat the expiry POST, a cancellation or a TLS refusal.
        let retryable = request.httpMethod == "GET"
        let budget = Date().addingTimeInterval(60)
        var attempt = 1
        while true {
            let configuration = URLSessionConfiguration.ephemeral
            configuration.timeoutIntervalForRequest = request.timeoutInterval
            configuration.timeoutIntervalForResource = request.timeoutInterval + 3
            // Specify disabled proxy settings for the private loopback connection.
            configuration.connectionProxyDictionary = [
                "HTTPEnable": 0, "HTTPSEnable": 0, "SOCKSEnable": 0,
                "ProxyAutoConfigEnable": 0, "ProxyAutoDiscoveryEnable": 0,
            ]
            let session = URLSession(
                configuration: configuration,
                delegate: FixtureSessionDelegate(caDER: anchor, scenario: scenario), delegateQueue: nil
            )
            defer { session.invalidateAndCancel() }
            let label = scenario
            let deadline = request.timeoutInterval + 5
            let category: String
            do {
                return try await withCheckedThrowingContinuation { continuation in
                    let result = FixtureReadResult(continuation)
                    let task = session.dataTask(with: request) { data, response, error in
                        if let error {
                            _ = result.finish(.failure(error))
                        } else if let data, let response {
                            _ = result.finish(.success((data, response)))
                        } else {
                            _ = result.finish(.failure(URLError(.badServerResponse)))
                        }
                    }
                    task.resume()
                    DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + deadline) {
                        guard result.finish(.failure(FixtureReadDeadline())) else { return }
                        // Printed off the main actor, so it appears even if the test is blocked.
                        publish("ONESA_ACCOUNT_FIXTURE_TRANSPORT \(label):deadline")
                        task.cancel()
                    }
                }
            } catch {
                switch (error as? URLError)?.code {
                case .timedOut: category = "timeout"
                case .cannotConnectToHost, .networkConnectionLost, .notConnectedToInternet: category = "connection"
                case .secureConnectionFailed, .serverCertificateHasBadDate, .serverCertificateUntrusted,
                     .serverCertificateHasUnknownRoot, .serverCertificateNotYetValid: category = "tls"
                case .cancelled, .userCancelledAuthentication: category = "cancelled"
                default:
                    category = error is FixtureReadDeadline ? "deadline" :
                        error is CancellationError ? "cancelled" : "other"
                }
                if category != "deadline" {
                    publish("ONESA_ACCOUNT_FIXTURE_TRANSPORT \(scenario):\(category)")
                    publish("ONESA_ACCOUNT_FIXTURE_ERROR \(scenario):primary:\(fixtureErrorCode(error))")
                    if let cause = (error as NSError).userInfo[NSUnderlyingErrorKey] as? NSError {
                        publish("ONESA_ACCOUNT_FIXTURE_ERROR \(scenario):underlying:\(fixtureErrorCode(cause))")
                    }
                }
                guard retryable, Date() < budget,
                      ["timeout", "deadline", "connection", "other"].contains(category) else { throw error }
            }
            checkpoint("fixture-read-retried")
            try await Task.sleep(nanoseconds: UInt64(min(attempt, 4)) * 500_000_000)
            attempt += 1
        }
    }

    @MainActor private func receivedStartAttempts() async throws -> Int {
        var request = URLRequest(url: try XCTUnwrap(URL(string: "https://127.0.0.1:54844/__onesa_fixture/start-receipt")))
        request.timeoutInterval = 5
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue(try XCTUnwrap(ProcessInfo.processInfo.environment["ONESA_FIXTURE_CONTROL"]),
                         forHTTPHeaderField: "x-onesa-fixture-control")
        let (data, response) = try await fixtureData(for: request)
        let status = try XCTUnwrap(response as? HTTPURLResponse).statusCode
        _ = try XCTUnwrap(status == 200 ? true : nil, "Native fixture start receipt is available")
        let counts = try JSONDecoder().decode([String: Int].self, from: data)
        return try XCTUnwrap(counts["attempts"], "Fixture returned its native start count")
    }

    @MainActor private func awaitStart(after previous: Int, seconds: TimeInterval) async throws -> Int {
        let deadline = Date().addingTimeInterval(seconds)
        var observed = try await receivedStartAttempts()
        while observed == previous && Date() < deadline {
            try await Task.sleep(nanoseconds: 350_000_000)
            observed = try await receivedStartAttempts()
        }
        return observed
    }

    @MainActor private func receivedPortalPages() async throws -> PortalReceipt {
        var request = URLRequest(url: try XCTUnwrap(URL(string: "https://127.0.0.1:54844/__onesa_fixture/page-receipt")))
        request.timeoutInterval = 5
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue(try XCTUnwrap(ProcessInfo.processInfo.environment["ONESA_FIXTURE_CONTROL"]),
                         forHTTPHeaderField: "x-onesa-fixture-control")
        let (data, response) = try await fixtureData(for: request)
        let status = try XCTUnwrap(response as? HTTPURLResponse).statusCode
        _ = try XCTUnwrap(status == 200 ? true : nil, "Portal page receipt is available")
        let counts = try JSONDecoder().decode([String: Int].self, from: data)
        _ = try XCTUnwrap(Set(counts.keys) == ["interactions", "exchanges"] ? true : nil, "Fixture page receipt shape")
        return PortalReceipt(pages: try XCTUnwrap(counts["interactions"], "Fixture returned its served sign-in form count"),
                             exchanges: try XCTUnwrap(counts["exchanges"], "Fixture returned its native exchange count"))
    }

    // Wait on the fixture's receipt until a Portal sign-in page has been served
    // or, when allowed, the app has exchanged a code. This polls the host over
    // HTTP only: on slow hosted runners, querying the loading system browser's
    // accessibility tree has stalled it, and a full WebKit snapshot has timed out.
    @MainActor private func awaitPortalReceipt(after previous: PortalReceipt, seconds: TimeInterval,
                                               exchangeCounts: Bool = false) async throws -> String? {
        let deadline = Date().addingTimeInterval(seconds)
        while true {
            let observed = try await receivedPortalPages()
            if exchangeCounts && observed.exchanges > previous.exchanges { return "portal-session-reused" }
            if observed.pages > previous.pages { return "portal-page-served" }
            if Date() >= deadline { return nil }
            try await Task.sleep(nanoseconds: 750_000_000)
        }
    }

    @MainActor private func receivedCredentialPosts(_ role: String) async throws -> Int {
        var request = URLRequest(url: try XCTUnwrap(URL(string: "https://127.0.0.1:54844/__onesa_fixture/credential-receipt")))
        request.timeoutInterval = 5
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue(try XCTUnwrap(ProcessInfo.processInfo.environment["ONESA_FIXTURE_CONTROL"]), forHTTPHeaderField: "x-onesa-fixture-control")
        request.setValue(role, forHTTPHeaderField: "x-onesa-fixture-role")
        let (data, response) = try await fixtureData(for: request)
        let status = try XCTUnwrap(response as? HTTPURLResponse).statusCode
        if status == 409 { checkpoint("unexpected-credential-route") }
        if status == 412 { checkpoint("interaction-not-observed") }
        _ = try XCTUnwrap(status == 200 ? true : nil, "Current cold fixture flow is observable")
        let receipt = try JSONDecoder().decode([String: Int].self, from: data)
        return try XCTUnwrap(receipt["credentialPosts"], "Issuer returned a credential count")
    }

    @MainActor private func login(_ role: String, in web: XCUIElement, factor: String, remember: Bool = false) async throws {
        let email = field("Email address", in: web)
        XCTAssertTrue(waitFor({ email.exists }, seconds: 20), "Portal email field")
        let address = role + "@example.test"
        try enter(address, into: "Email address", in: web)
        let password = field("Password", in: web)
        try dismissNativeKeyboard()
        try enter(XCTUnwrap(ProcessInfo.processInfo.environment["ONESA_FIXTURE_PASSWORD"]), into: "Password", in: web)
        try dismissNativeKeyboard()
        checkpoint("credentials-filled")
        if remember {
            let checkbox = web.checkBoxes["Remember this browser"].firstMatch
            let toggle = web.switches["Remember this browser"].firstMatch
            XCTAssertTrue(waitFor({ checkbox.exists || toggle.exists }, seconds: 10), "Remember browser control")
            let control = checkbox.exists ? checkbox : toggle
            if control.value as? String != "1" { control.tap() }
            XCTAssertEqual(control.value as? String, "1", "Explicit remembered browser session")
        }
        let code = field("Authenticator or recovery code", in: web)
        let submit = web.buttons["Continue"].firstMatch
        var submittedCount = 0
        @MainActor func submitForm(requireFactor: Bool = false) async throws {
            // A tap on a disabled or incomplete web form can leave the browser
            // on the same screen without sending a credential request.
            @MainActor func formReady() -> Bool {
                guard submit.exists, submit.isEnabled, submit.isHittable,
                      (email.value as? String) == address,
                      let masked = password.value as? String,
                      !masked.isEmpty, masked != password.placeholderValue else { return false }
                return !requireFactor || (code.value as? String) == factor
            }
            let ready = waitFor(formReady, seconds: 20)
            if !ready { browserFailureState() }
            let prior = try await receivedCredentialPosts(role)
            _ = try XCTUnwrap(prior == submittedCount ? true : nil, "Issuer count matches the current form")
            try XCTUnwrap(ready ? submit : nil, "Filled Portal form is ready to submit").tap()
            let expected = submittedCount + 1
            @MainActor func observedCount() async throws -> Int {
                let deadline = Date().addingTimeInterval(8)
                var count = try await receivedCredentialPosts(role)
                while count == submittedCount && Date() < deadline {
                    try await Task.sleep(nanoseconds: 250_000_000)
                    count = try await receivedCredentialPosts(role)
                }
                return count
            }
            var observed = try await observedCount()
            if observed == submittedCount && formReady() {
                // WebKit can expose a hittable mirrored button whose synthetic
                // tap never reaches the form. Use one visible browser touch only
                // after the independent issuer still reports the prior count.
                let visible = web.frame.intersection(submit.frame)
                if !visible.isEmpty, try await receivedCredentialPosts(role) == submittedCount {
                    let offset = CGVector(dx: visible.midX - web.frame.minX, dy: visible.midY - web.frame.minY)
                    checkpoint("retry-visible-form-touch")
                    web.coordinate(withNormalizedOffset: .zero).withOffset(offset).tap()
                    observed = try await observedCount()
                }
            }
            if observed != expected { browserFailureState() }
            _ = try XCTUnwrap(observed == expected ? true : nil, "Issuer observed exactly one form submission")
            submittedCount = expected
        }
        // WebKit can expose the conditional MFA input in its accessibility
        // tree before the Portal has issued the challenge. Presence alone is
        // not proof that the MFA form is visible; submit the password form
        // unless the factor input is actually enabled and hittable.
        if role == "admin" && !(code.exists && code.isEnabled && code.isHittable) {
            try await submitForm()
            XCTAssertTrue(waitFor({ code.exists && code.isEnabled && code.isHittable }, seconds: 20),
                          "Portal MFA challenge is visible and ready")
            checkpoint("mfa-visible")
        }
        if role == "admin" {
            try enter(factor, into: "Authenticator or recovery code", in: web)
            try dismissNativeKeyboard()
        }
        try await submitForm(requireFactor: role == "admin")
        checkpoint("submitted")
    }

    @MainActor private func inSheet(_ name: String, browserOnly: Bool = false, readyForInput: Bool = false) -> XCUIElement? {
        if browserOnly && ![.runningForeground, .runningBackground].contains(authSheet.state) &&
            safari.state != .runningForeground { return nil }
        for surface in browserOwners {
            observe(.query, owner: ownerName(surface), value: 0)
            let webViews = surface.webViews.allElementsBoundByIndex
            observe(.query, owner: ownerName(surface), value: 1)
            observe(.webviews, owner: ownerName(surface), value: webViews.count)
            for web in webViews {
                if name == "Email address" {
                    let email = field(name, in: web)
                    if email.exists && (!readyForInput || (email.isEnabled && email.isHittable)) { return web }
                } else {
                    let action = web.buttons[name]
                    if action.exists && action.isEnabled && action.isHittable { return web }
                }
            }
            // The embedded browser may expose its form on the owning app's
            // accessibility tree, outside its WebView descendants. Verify the
            // issuer context before inspecting unique typed fields there.
            guard issuerFormContext(surface) else { continue }
            if name == "Email address" {
                let email = field(name, in: surface)
                let password = field("Password", in: surface)
                if email.exists && password.exists && email.isEnabled && password.isEnabled &&
                    !email.frame.intersection(app.frame).isEmpty { return surface }
            } else {
                let action = surface.buttons[name]
                if action.exists && action.isEnabled && action.isHittable { return surface }
            }
        }
        return nil
    }

    @MainActor private func signIn(_ role: String, warm: Bool, factor: String) async throws {
        scenario = role + (warm ? ":warm" : ":cold")
        checkpoint("start")
        let address = role + "@example.test"
        let accountHeading = app.staticTexts["Onesa account"]
        let signInButton = app.buttons["Sign in with Onesa"]
        app.launch()
        if warm {
            XCTAssertTrue(waitFor({ app.staticTexts["Your Onesa session or workspace access has changed. Sign in again."].exists }, seconds: 45), "Expired product session requires real sign-in")
        } else {
            let account = app.buttons["Onesa account"]
            // A cold launch can already show the signed-out account screen.
            // Require a real, actionable entry on either product screen.
            func onAccount() -> Bool {
                accountHeading.exists && signInButton.exists && signInButton.isEnabled && signInButton.isHittable
            }
            XCTAssertTrue(waitFor({ onAccount() || (account.exists && account.isHittable) }, seconds: 100),
                          "Signed-out Drone account or planner")
            for attempt in 0..<2 {
                // The screen may still be rendering: re-read through the waits.
                if waitFor({ onAccount() }, seconds: 2) { break }
                XCTAssertTrue(waitFor({ account.exists && account.isHittable }, seconds: 10), "Account entry is hittable")
                account.tap()
                if waitFor({ accountHeading.exists && signInButton.exists }, seconds: 10) { break }
                // Only retry idempotent navigation if the original planner is
                // still visibly active. Never repeat a sign-in request.
                if attempt == 1 || !probe({ !signInButton.exists && account.exists && account.isHittable }) { break }
            }
        }
        XCTAssertTrue(waitFor({
            accountHeading.exists && signInButton.exists && signInButton.isEnabled && signInButton.isHittable
        }), "Account sign-in is ready")
        checkpoint("account-screen-ready")
        let previous = (role == "admin" ? 2 : 0) + (warm ? 1 : 0)
        checkpoint("start-receipt-requested")
        let before = try await receivedStartAttempts()
        _ = try XCTUnwrap(before == previous ? true : nil, "No unexpected native sign-in attempt")
        // A cold sign-in loads Portal's form. Count it before the browser opens.
        let pagesBefore = try await receivedPortalPages()
        // This button is already hittable and uniquely identified by its label.
        // Use the element tap instead of acquiring a separate normalized-coordinate
        // hit point, where the hosted driver stopped during the cold admin flow.
        checkpoint("sign-in-touch-requested")
        signInButton.tap()
        checkpoint("sign-in-tapped")
        var observed = try await awaitStart(after: previous, seconds: 8)
        // XCTest can lose a tap while React Native settles the screen. Retry
        // only an unobserved touch with the same foreground and enabled button.
        if observed == previous && probe({ app.state == .runningForeground &&
            safari.state != .runningForeground && authSheet.state != .runningForeground &&
            !app.alerts.firstMatch.exists && browserConsentAlert() == nil &&
            accountHeading.exists && signInButton.exists && signInButton.isEnabled && signInButton.isHittable }) {
            let stillUnsent = try await receivedStartAttempts()
            if stillUnsent == previous {
                checkpoint("retry-unobserved-start-touch")
                signInButton.tap()
                observed = try await awaitStart(after: previous, seconds: 12)
            } else {
                observed = stillUnsent
            }
        }
        _ = try XCTUnwrap(observed == previous + 1 ? true : nil, "Exactly one real native sign-in request")
        if warm {
            let reuse = "Continue as " + address
            let returned = app.buttons["Open my field planner"]
            // Portal may return straight to the app with a code. Then only the
            // product needs inspecting; never query the closing sheet's WebKit tree.
            var silentlyReused = false
            let reused = try await awaitBrowser(pageServed: {
                let gate = try await self.awaitPortalReceipt(after: pagesBefore, seconds: 120, exchangeCounts: true)
                silentlyReused = gate == "portal-session-reused"
                return gate
            }) {
                if returned.exists { return true }
                if !silentlyReused, let web = self.inSheet(reuse, browserOnly: true) { web.buttons[reuse].tap() }
                return returned.exists
            }
            if !reused { browserFailureState() }
            XCTAssertTrue(reused, "Reused active Portal session without entering credentials")
        } else {
            let browserReady = try await awaitBrowser(pageServed: {
                try await self.awaitPortalReceipt(after: pagesBefore, seconds: 120)
            }) { self.inSheet("Email address", browserOnly: true, readyForInput: true) != nil }
            if !browserReady { browserFailureState() }
            XCTAssertTrue(browserReady, "Portal login in system browser")
            let web = try XCTUnwrap(inSheet("Email address", browserOnly: true, readyForInput: true))
            checkpoint("browser-ready")
            try await login(role, in: web, factor: factor, remember: true)
        }
        let identity = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", address)).firstMatch
        // After a password is submitted in the sign-in sheet, iOS may offer to
        // save it. That prompt is modal and hides the app's account screen from
        // XCTest. Decline it once; the wait must still find the returned account.
        var declinedPasswordSave = false
        func declinePasswordSave() {
            guard !declinedPasswordSave, let notNow = passwordSavePrompt() else { return }
            notNow.tap()
            declinedPasswordSave = true
            checkpoint("password-save-declined")
        }
        // Login starts unlocked. Only after the code exchange and the Keychain
        // write does the account screen lock while still contacting Onesa: a
        // disabled Check connection beside "Contacting Onesa…". An enabled
        // Check connection is the final reconnect prompt and does not qualify.
        let checking = app.buttons.matching(NSPredicate(
            format: "label == %@ AND enabled == NO", "Check connection")).firstMatch
        let contacting = app.staticTexts["Contacting Onesa…"]
        var verifying = false
        let callback = waitFor({
            if identity.exists { return true }
            declinePasswordSave()
            if app.state == .runningForeground && checking.exists && contacting.exists { verifying = true }
            return identity.exists || verifying
        }, seconds: 45)
        // Keep the callback deadline. Once the app is verifying the stored
        // session, give those reads their own window: three 12 s reads and the
        // 1.5 s and 3 s backoffs take up to 40.5 s.
        if callback && !identity.exists && verifying { checkpoint("session-verifying") }
        let returned = callback && waitFor({
            declinePasswordSave()
            return identity.exists
        }, seconds: 45)
        if !returned { browserFailureState() }
        _ = try XCTUnwrap(returned ? identity : nil, "OS callback returned the requested account")
        checkpoint("identity-returned")
        let assigned = role == "admin" ? "Onesa administrator" : "Fixture workspace · operator"
        XCTAssertTrue(app.staticTexts[assigned].exists, "Expected account authority")
        // Establish the private planner and its identity before destroying the process.
        // The profile header can render while the native callback sheet is still dismissing.
        let openPlanner = app.buttons["Open my field planner"]
        let privatePlanner = app.buttons[address]
        let canOpenPlanner = waitFor({ openPlanner.exists && openPlanner.isEnabled && openPlanner.isHittable })
        if !canOpenPlanner { browserFailureState() }
        try XCTUnwrap(canOpenPlanner ? openPlanner : nil, "Authenticated planner is ready to open").tap()
        let enteredPlanner = waitFor({ app.state == .runningForeground && privatePlanner.exists && privatePlanner.isHittable })
        if !enteredPlanner { browserFailureState() }
        _ = try XCTUnwrap(enteredPlanner ? privatePlanner : nil, "Original account opens its private planner")
        checkpoint("private-planner-open")
        app.terminate()
        _ = try XCTUnwrap(app.wait(for: .notRunning, timeout: 15) ? true : nil, "Original planner process stopped")
        app.launch()
        let restored = app.buttons[address]
        let reconnect = app.staticTexts["Reconnect to verify your Onesa account, or sign out to use the device planner."]
        let checkConnection = app.buttons["Check connection"]
        var checkedConnection = false
        var reopenedPlanner = false
        let restoredPlanner = waitFor({
            if restored.exists && restored.isHittable { return true }
            // A cold Keychain or network read can lock the account screen.
            // Revalidate its existing session once using the actual product UI.
            if !checkedConnection && reconnect.exists && checkConnection.exists &&
                checkConnection.isEnabled && checkConnection.isHittable {
                checkedConnection = true
                checkConnection.tap()
            } else if !reopenedPlanner && identity.exists && app.staticTexts[assigned].exists &&
                        openPlanner.exists && openPlanner.isEnabled && openPlanner.isHittable {
                // After a successful reconnect the app stays on the account
                // page. Only reopen a planner with this exact identity and role.
                reopenedPlanner = true
                openPlanner.tap()
            }
            return false
        }, seconds: 75)
        if !restoredPlanner { browserFailureState() }
        let restoredAccount = try XCTUnwrap(restoredPlanner ? restored : nil,
                                           "Keychain session survives relaunch")
        let startsAfterRestore = try await receivedStartAttempts()
        XCTAssertEqual(startsAfterRestore, previous + 1, "Keychain restore did not start another sign-in")
        checkpoint("keychain-restored")
        restoredAccount.tap()
        XCTAssertTrue(waitFor({ app.staticTexts[assigned].exists }, seconds: 15), "Revalidated account authority")
        if warm {
            app.buttons["Sign out of Onesa"].tap()
            XCTAssertTrue(waitFor({ app.staticTexts["Signed out of Onesa."].exists }, seconds: 30), "Confirmed central sign-out")
            checkpoint("central-logout")
        } else {
            try await expireProductSession(role)
        }
        app.terminate()
    }

    @MainActor private func expireProductSession(_ role: String) async throws {
        var request = URLRequest(url: try XCTUnwrap(URL(string: "https://127.0.0.1:54844/__onesa_fixture/expire-product-session")))
        request.httpMethod = "POST"
        request.timeoutInterval = 15
        request.setValue(try XCTUnwrap(ProcessInfo.processInfo.environment["ONESA_FIXTURE_CONTROL"]), forHTTPHeaderField: "x-onesa-fixture-control")
        request.setValue(role, forHTTPHeaderField: "x-onesa-fixture-role")
        let (data, response) = try await fixtureData(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200, "Scoped fixture product expiry")
        let receipt = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(receipt["expiredProductSessions"] as? Int, 1, "Exactly one product session expired")
        XCTAssertEqual(receipt["portalSessionRowsUnchanged"] as? Bool, true, "Portal session remains unchanged")
        XCTAssertEqual(receipt["expectedRoleVerified"] as? Bool, true, "Expiry belongs to expected synthetic role")
        XCTAssertEqual(receipt["expectedProductSubjectVerified"] as? Bool, true, "Expiry belongs to expected immutable subject")
    }

    @MainActor func testPortalSignInAndSystemCallback() async throws {
        continueAfterFailure = false
        started = Date()
        let env = ProcessInfo.processInfo.environment
        for role in ["member", "admin"] {
            try await signIn(role, warm: false, factor: try XCTUnwrap(env["ONESA_FIXTURE_FACTOR"]))
            try await signIn(role, warm: true, factor: "")
        }
    }
}
