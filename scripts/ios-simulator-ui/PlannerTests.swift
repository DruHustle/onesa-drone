import XCTest

final class PlannerTests: XCTestCase {
    @MainActor private lazy var app = XCUIApplication()

    // XCTest reports "Timed out while evaluating UI query" when the simulator is
    // too busy to answer one accessibility snapshot. On hosted runners that has
    // happened while a freshly launched app rendered its first screen, and the
    // same wait then found the screen. Tolerate up to three such stalls per test
    // without using up the wait they interrupted. Every wait must still observe
    // its expected state, and every other issue is recorded as before.
    private let stallLock = NSLock()
    private var stalls = 0
    private var stalledQueries: Int {
        stallLock.lock()
        defer { stallLock.unlock() }
        return stalls
    }

    override func record(_ issue: XCTIssue) {
        if issue.compactDescription.contains("Timed out while evaluating UI query") {
            stallLock.lock()
            let tolerated = stalls < 3
            if tolerated { stalls += 1 }
            let count = stalls
            stallLock.unlock()
            if tolerated {
                print("ONESA_PLANNER_UI_QUERY_STALLED \(count)")
                return
            }
        }
        super.record(issue)
    }

    /// Waits like XCTest's existence wait, but a tolerated UI query stall does not use it up.
    @MainActor private func appears(_ element: XCUIElement, within seconds: TimeInterval) -> Bool {
        var deadline = Date().addingTimeInterval(seconds)
        repeat {
            let stallsBefore = stalledQueries
            let began = Date()
            if element.waitForExistence(timeout: min(5, max(0.5, deadline.timeIntervalSinceNow))) { return true }
            if stalledQueries != stallsBefore { deadline.addTimeInterval(Date().timeIntervalSince(began)) }
        } while Date() < deadline
        return false
    }

    @MainActor private func openTab(_ name: String) {
        let headings = ["Plan": "Mission planner", "Missions": "Encrypted drafts",
                        "Aircraft": "Aircraft & safety", "Video": "Video & evidence"]
        let tab = app.descendants(matching: .any)["planner-tab-" + name]
        let heading = app.staticTexts[headings[name]!]
        XCTAssertTrue(appears(tab, within: 10))
        // Selecting a tab is idempotent. A synthesized first tap can leave the
        // previous tab selected; retry that navigation once, never its actions.
        for _ in 0..<2 {
            XCTAssertTrue(tab.isHittable, "Requested planner tab is hittable")
            tab.tap()
            if appears(heading, within: 10) { return }
        }
        XCTFail("Requested planner tab heading")
    }

    /// Every signed-out launch starts on the opening. Its buttons are enabled
    /// once the app has checked for a saved session.
    @MainActor private func openDevicePlanner(within seconds: TimeInterval) {
        XCTAssertTrue(appears(app.staticTexts["Where deliveries learn to fly."], within: seconds))
        XCTAssertTrue(appears(app.staticTexts["Simulation only. No aircraft is connected or controlled."], within: 10))
        let plan = app.buttons["Plan on this device"]
        XCTAssertTrue(appears(plan, within: 10))
        reveal(plan)
        let deadline = Date().addingTimeInterval(15)
        while !plan.isEnabled && Date() < deadline { Thread.sleep(forTimeInterval: 0.25) }
        XCTAssertTrue(plan.isEnabled, "Device planner entry is enabled")
        plan.tap()
    }

    @MainActor private func reveal(_ element: XCUIElement) {
        let scroll = app.scrollViews.firstMatch
        XCTAssertTrue(appears(scroll, within: 10))
        let viewport = scroll.frame.insetBy(dx: 0, dy: 12)
        let lower = scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.94, dy: 0.65))
        let upper = scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.94, dy: 0.40))
        // Move toward the control from the current scroll offset. A full
        // swipe can skip a short button row or reset progress through the form.
        for _ in 0..<20 {
            let frame = element.exists ? element.frame : .null
            let center = CGPoint(x: frame.midX, y: frame.midY)
            if !frame.isEmpty && viewport.contains(center) && element.isHittable { return }
            let above = !frame.isEmpty && center.y < viewport.midY
            let start = above ? upper : lower
            let end = above ? lower : upper
            start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.15)
        }
        XCTFail("Expected planner control never appeared on screen: \(element)")
    }

    @MainActor private func capture(_ name: String) throws {
        guard ProcessInfo.processInfo.environment["ONESA_PLANNER_IMAGES"] == "1" else { return }
        let documents = try XCTUnwrap(FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first)
        try app.screenshot().pngRepresentation.write(to: documents.appendingPathComponent(name), options: .atomic)
    }

    @MainActor override func tearDownWithError() throws {
        if testRun?.hasSucceeded == false {
            // This test never opens an account or enters credentials.
            try capture("planner-failure.png")
        }
        try super.tearDownWithError()
    }

    @MainActor func testOfflineDraftSurvivesRelaunchAndHardwareStaysLocked() throws {
        continueAfterFailure = false
        app.launch()
        openDevicePlanner(within: 100)
        // The first screen can still be rendering; a stall here must not fail a present screen.
        XCTAssertTrue(appears(app.staticTexts["Mission planner"], within: 10))
        XCTAssertTrue(appears(app.staticTexts["Simulation only. Physical launch and remote commands are disabled."], within: 10))
        try capture("planner.png")
        openTab("Missions")
        XCTAssertTrue(appears(app.staticTexts["No saved routes yet. Create one under Plan."], within: 10))

        openTab("Plan")
        let example = app.buttons["Load example"]
        reveal(example)
        example.tap()
        XCTAssertTrue(appears(app.staticTexts["Illustrative points loaded, not your farm or actual aircraft GPS."], within: 10))
        let save = app.buttons["planner-save-draft"]
        XCTAssertTrue(appears(save, within: 10))
        XCTAssertEqual(save.label, "Save encrypted draft")
        XCTAssertTrue(save.isEnabled)
        // XCTest brings an existing off-screen button into view before tapping.
        save.tap()
        XCTAssertTrue(appears(app.staticTexts["Example security perimeter"], within: 15))

        app.terminate()
        app.launch()
        openDevicePlanner(within: 75)
        XCTAssertTrue(appears(app.staticTexts["Mission planner"], within: 10))
        openTab("Missions")
        let title = app.staticTexts["Example security perimeter"]
        XCTAssertTrue(appears(title, within: 15))
        let open = app.buttons["Open route"]
        reveal(open)
        open.tap()
        XCTAssertTrue(appears(app.staticTexts["Draft loaded. Physical aircraft remains disconnected."], within: 10))
        let name = app.textFields["Mission name"]
        reveal(name)
        XCTAssertEqual(name.value as? String, "Example security perimeter")

        openTab("Aircraft")
        reveal(app.staticTexts["Disconnected"].firstMatch)
        XCTAssertTrue(app.staticTexts["Waypoint dispatch"].exists)
        XCTAssertTrue(app.staticTexts["Disabled"].firstMatch.exists)
        openTab("Video")
        reveal(app.staticTexts["No live feed"].firstMatch)
        try capture("locked-video.png")
    }
}
