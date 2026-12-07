import Cocoa
import WebKit

final class LucidAppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    private let baseURLString = "http://127.0.0.1:4789"
    private lazy var localSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.connectionProxyDictionary = [:]
        cfg.timeoutIntervalForRequest = 2.0
        cfg.timeoutIntervalForResource = 3.0
        return URLSession(configuration: cfg)
    }()
    private var window: NSWindow!
    private var webView: WKWebView!
    private var statusItem: NSStatusItem!

    private var statusSummaryItem: NSMenuItem!
    private var statusShieldItem: NSMenuItem!

    private var backendProcess: Process?
    private var didStartBackend = false
    private var statusTimer: Timer?
    private var isServerReady = false
    private var webViewLoaded = false

    // MARK: - App Lifecycle

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        setupMainMenu()
        setupWindow()
        setupStatusBar()
        showLoadingScreen()

        // Ensure backend is running (connect to existing or spawn local Python server)
        checkServerReady { [weak self] ready in
            guard let self = self else { return }
            if ready {
                self.onServerReady()
            } else {
                self.startBackendProcess()
                self.waitForServer(attemptsLeft: 60)
            }
        }

        statusTimer = Timer.scheduledTimer(withTimeInterval: 15.0, repeats: true) { [weak self] _ in
            self?.refreshMenuBarStatus()
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showMainWindow()
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        statusTimer?.invalidate()
        stopBackendIfOwned()
    }

    // MARK: - Window & WebView

    private func setupWindow() {
        let initialRect = NSRect(x: 0, y: 0, width: 1380, height: 880)
        window = NSWindow(
            contentRect: initialRect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.title = "Lucid"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isMovableByWindowBackground = false
        window.appearance = NSAppearance(named: .darkAqua)
        window.backgroundColor = NSColor(srgbRed: 0.055, green: 0.055, blue: 0.07, alpha: 1.0)
        window.minSize = NSSize(width: 960, height: 640)
        window.center()
        window.setFrameAutosaveName("LucidMainWindowFrame")
        window.isReleasedWhenClosed = false
        window.delegate = self

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")

        // Give topbar subtle left padding for macOS traffic lights when running inside Lucid.app
        let trafficLightCSS = """
        (function() {
            const style = document.createElement('style');
            style.textContent = `
                .topbar { padding-left: 84px !important; -webkit-app-region: drag; }
                .topbar button, .topbar a, .topbar select, .topbar input, .topbar .nav-tabs, .topbar .day-picker { -webkit-app-region: no-drag; }
            `;
            document.documentElement.appendChild(style);
        })();
        """
        let userScript = WKUserScript(source: trafficLightCSS, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
        config.userContentController.addUserScript(userScript)

        webView = WKWebView(frame: window.contentView!.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.setValue(false, forKey: "drawsBackground")

        window.contentView?.addSubview(webView)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        // Hide to Menu Bar instead of terminating so tracking & Focus Shield stay alive!
        window.orderOut(nil)
        return false
    }

    private func showLoadingScreen() {
        let html = """
        <!doctype html>
        <html lang="tr">
        <head>
        <meta charset="utf-8" />
        <style>
          body {
            margin: 0; height: 100vh; display: flex; flex-direction: column;
            align-items: center; justify-content: center; gap: 16px;
            background: radial-gradient(circle at 50% 30%, #141c2f 0%, #0d0d10 72%);
            color: #f5f5f7; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", sans-serif;
            user-select: none;
          }
          .orb {
            width: 64px; height: 64px; border-radius: 20px;
            background: linear-gradient(145deg, #38bdf8, #0a84ff, #30d158);
            box-shadow: 0 12px 36px rgba(10,132,255,0.45);
            display: flex; align-items: center; justify-content: center;
            font-size: 30px; animation: pulse 1.8s ease-in-out infinite;
          }
          h1 { margin: 0; font-size: 24px; font-weight: 700; letter-spacing: -0.02em; }
          p { margin: 0; font-size: 13.5px; color: #98989d; }
          @keyframes pulse {
            0%, 100% { transform: scale(1); opacity: 1; }
            50% { transform: scale(1.06); opacity: 0.85; }
          }
        </style>
        </head>
        <body>
          <div class="orb">💧</div>
          <h1>Lucid</h1>
          <p>Yerel odak motoru başlatılıyor...</p>
        </body>
        </html>
        """
        webView.loadHTMLString(html, baseURL: nil)
    }

    private func showErrorScreen(_ message: String) {
        let escaped = message
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
        let html = """
        <!doctype html>
        <html lang="tr">
        <head><meta charset="utf-8" />
        <style>
          body {
            margin: 0; height: 100vh; display: flex; flex-direction: column;
            align-items: center; justify-content: center; gap: 12px; padding: 32px;
            background: #0d0d10; color: #f5f5f7; text-align: center;
            font-family: -apple-system, BlinkMacSystemFont, sans-serif;
          }
          code { background: rgba(255,255,255,0.08); padding: 6px 10px; border-radius: 8px; color: #7dd3fc; font-size: 12px; }
        </style>
        </head>
        <body>
          <h2>Lucid başlatılamadı</h2>
          <p style="color:#98989d;max-width:520px;line-height:1.5;">\(escaped)</p>
          <code>~/Library/Logs/Lucid.log</code>
        </body>
        </html>
        """
        webView.loadHTMLString(html, baseURL: nil)
    }

    // MARK: - Menu Bar (NSStatusItem)

    private func setupStatusBar() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = statusItem.button {
            button.title = "💧 Lucid"
            button.font = NSFont.monospacedDigitSystemFont(ofSize: 12.5, weight: .semibold)
        }

        let menu = NSMenu()

        statusSummaryItem = NSMenuItem(title: "Odak Şişesi: Yükleniyor...", action: nil, keyEquivalent: "")
        statusSummaryItem.isEnabled = false
        menu.addItem(statusSummaryItem)

        statusShieldItem = NSMenuItem(title: "🛡️ Odak Kalkanı: Kontrol ediliyor...", action: nil, keyEquivalent: "")
        statusShieldItem.isEnabled = false
        menu.addItem(statusShieldItem)

        menu.addItem(NSMenuItem.separator())

        let openItem = NSMenuItem(title: "Lucid'i Aç", action: #selector(showMainWindow), keyEquivalent: "")
        openItem.target = self
        menu.addItem(openItem)

        let tlItem = NSMenuItem(title: "⏱ Zaman Çizelgesi", action: #selector(openTimelineTab), keyEquivalent: "")
        tlItem.target = self
        menu.addItem(tlItem)

        let planItem = NSMenuItem(title: "💧 Odak & Plan", action: #selector(openPlanTab), keyEquivalent: "")
        planItem.target = self
        menu.addItem(planItem)

        let graphItem = NSMenuItem(title: "🧠 İkinci Beyin (Dot Graph)", action: #selector(openGraphTab), keyEquivalent: "")
        graphItem.target = self
        menu.addItem(graphItem)

        menu.addItem(NSMenuItem.separator())

        let browserItem = NSMenuItem(title: "Tarayıcıda Aç (localhost:4789)", action: #selector(openInBrowser), keyEquivalent: "")
        browserItem.target = self
        menu.addItem(browserItem)

        let reloadItem = NSMenuItem(title: "Yenile", action: #selector(reloadWebView), keyEquivalent: "")
        reloadItem.target = self
        menu.addItem(reloadItem)

        menu.addItem(NSMenuItem.separator())

        let quitItem = NSMenuItem(title: "Lucid'den Çık", action: #selector(quitApp), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        statusItem.menu = menu
    }

    private func refreshMenuBarStatus() {
        guard let url = URL(string: "\(baseURLString)/api/shield") else { return }
        var req = URLRequest(url: url)
        req.timeoutInterval = 3.0
        localSession.dataTask(with: req) { [weak self] data, _, error in
            guard let self = self, error == nil, let data = data,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                return
            }
            let fillPct = Int(round((obj["fill_pct"] as? Double) ?? 0.0))
            let goalReached = (obj["goal_reached"] as? Bool) ?? false
            let isBedtime = (obj["is_bedtime"] as? Bool) ?? false
            let enabled = (obj["enabled"] as? Bool) ?? true
            let focusSec = (obj["focus_seconds"] as? Int) ?? 0
            let targetMin = (obj["target_minutes"] as? Int) ?? 240

            let focusFmt = self.formatDuration(seconds: focusSec)
            let targetFmt = self.formatDuration(seconds: targetMin * 60)

            DispatchQueue.main.async {
                if isBedtime {
                    self.statusItem.button?.title = "🌙 Uyku"
                    self.statusShieldItem.title = "🌙 Uyku Kalkanı Aktif — Yatağına git"
                } else if goalReached {
                    self.statusItem.button?.title = "✅ %100"
                    self.statusShieldItem.title = "🎉 Şişe Doldu · Kalkan Serbest"
                } else {
                    self.statusItem.button?.title = "💧 %\(fillPct)"
                    self.statusShieldItem.title = enabled
                        ? "🛡️ Odak Kalkanı: Kilitli"
                        : "🛡️ Odak Kalkanı: Kapalı"
                }
                self.statusSummaryItem.title = "💧 Odak: \(focusFmt) / \(targetFmt) (%\(fillPct))"
            }
        }.resume()
    }

    private func formatDuration(seconds: Int) -> String {
        let mins = max(0, seconds / 60)
        let h = mins / 60
        let m = mins % 60
        if h == 0 { return "\(m) dk" }
        return m == 0 ? "\(h) sa" : "\(h) sa \(m) dk"
    }

    // MARK: - Main macOS Menu (Cmd+C, Cmd+V, Cmd+R, Cmd+Q...)

    private func setupMainMenu() {
        let mainMenu = NSMenu()

        // App Menu
        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu(title: "Lucid")
        appMenu.addItem(withTitle: "Lucid Hakkında", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "Lucid'i Gizle", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let hideOthers = appMenu.addItem(withTitle: "Diğerlerini Gizle", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
        hideOthers.keyEquivalentModifierMask = [.command, .option]
        appMenu.addItem(withTitle: "Tümünü Göster", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        appMenu.addItem(NSMenuItem.separator())
        let quitItem = NSMenuItem(title: "Lucid'den Çık", action: #selector(quitApp), keyEquivalent: "q")
        quitItem.target = self
        appMenu.addItem(quitItem)
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)

        // Edit Menu (essential for Copy/Paste/Undo inside WKWebView inputs!)
        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: "Düzenle")
        editMenu.addItem(withTitle: "Geri Al", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "Yinele", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(NSMenuItem.separator())
        editMenu.addItem(withTitle: "Kes", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Kopyala", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Yapıştır", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Tümünü Seç", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)

        // View Menu
        let viewMenuItem = NSMenuItem()
        let viewMenu = NSMenu(title: "Görünüm")
        let reload = NSMenuItem(title: "Yenile", action: #selector(reloadWebView), keyEquivalent: "r")
        reload.target = self
        viewMenu.addItem(reload)
        viewMenu.addItem(NSMenuItem.separator())
        let zoomIn = NSMenuItem(title: "Yakınlaştır", action: #selector(zoomInAction), keyEquivalent: "+")
        zoomIn.target = self
        viewMenu.addItem(zoomIn)
        let zoomOut = NSMenuItem(title: "Uzaklaştır", action: #selector(zoomOutAction), keyEquivalent: "-")
        zoomOut.target = self
        viewMenu.addItem(zoomOut)
        let zoomReset = NSMenuItem(title: "Gerçek Boyut", action: #selector(zoomResetAction), keyEquivalent: "0")
        zoomReset.target = self
        viewMenu.addItem(zoomReset)
        viewMenu.addItem(NSMenuItem.separator())
        viewMenu.addItem(withTitle: "Tam Ekran", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        viewMenuItem.submenu = viewMenu
        mainMenu.addItem(viewMenuItem)

        // Window Menu
        let winMenuItem = NSMenuItem()
        let winMenu = NSMenu(title: "Pencere")
        let closeWin = NSMenuItem(title: "Pencereyi Gizle", action: #selector(hideMainWindow), keyEquivalent: "w")
        closeWin.target = self
        winMenu.addItem(closeWin)
        winMenu.addItem(withTitle: "Küçült", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        winMenuItem.submenu = winMenu
        mainMenu.addItem(winMenuItem)

        NSApp.mainMenu = mainMenu
    }

    // MARK: - Actions

    @objc private func showMainWindow() {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    @objc private func hideMainWindow() {
        window.orderOut(nil)
    }

    @objc private func openTimelineTab() {
        showMainWindow()
        webView.evaluateJavaScript("document.querySelector('.nav-tab[data-view=\"timeline\"]')?.click();", completionHandler: nil)
    }

    @objc private func openPlanTab() {
        showMainWindow()
        webView.evaluateJavaScript("document.querySelector('.nav-tab[data-view=\"plan\"]')?.click();", completionHandler: nil)
    }

    @objc private func openGraphTab() {
        showMainWindow()
        webView.evaluateJavaScript("document.querySelector('.nav-tab[data-view=\"graph\"]')?.click();", completionHandler: nil)
    }

    @objc private func openInBrowser() {
        if let url = URL(string: baseURLString) {
            NSWorkspace.shared.open(url)
        }
    }

    @objc private func reloadWebView() {
        if webViewLoaded {
            webView.reloadFromOrigin()
            refreshMenuBarStatus()
            return
        }
        showLoadingScreen()
        checkServerReady { [weak self] ready in
            guard let self = self else { return }
            if ready {
                self.onServerReady()
            } else {
                self.startBackendProcess()
                self.waitForServer(attemptsLeft: 48)
            }
        }
    }

    @objc private func zoomInAction() {
        webView.pageZoom = min(1.6, webView.pageZoom + 0.1)
    }

    @objc private func zoomOutAction() {
        webView.pageZoom = max(0.7, webView.pageZoom - 0.1)
    }

    @objc private func zoomResetAction() {
        webView.pageZoom = 1.0
    }

    @objc private func quitApp() {
        stopBackendIfOwned()
        NSApp.terminate(nil)
    }

    // MARK: - Local Python Backend Lifecycle

    private func resolveProjectDirectory() -> URL? {
        let fm = FileManager.default
        // 1. Explicit path baked into Info.plist by build_mac_app.sh
        if let plistPath = Bundle.main.object(forInfoDictionaryKey: "LucidProjectPath") as? String,
           !plistPath.isEmpty {
            let candidate = URL(fileURLWithPath: plistPath)
            if fm.fileExists(atPath: candidate.appendingPathComponent("backend/server.py").path) {
                return candidate
            }
        }
        // 2. Sibling folder next to Lucid.app (e.g., lucid/Lucid.app)
        let bundleParent = Bundle.main.bundleURL.deletingLastPathComponent()
        if fm.fileExists(atPath: bundleParent.appendingPathComponent("backend/server.py").path) {
            return bundleParent
        }
        return nil
    }

    private func startBackendProcess() {
        guard let projectDir = resolveProjectDirectory() else {
            DispatchQueue.main.async {
                self.showErrorScreen("Lucid proje klasörü (backend/server.py) bulunamadı. Lütfen ./build_mac_app.sh betiğini proje klasöründen tekrar çalıştır.")
            }
            return
        }

        let logDir = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Logs", isDirectory: true)
        try? FileManager.default.createDirectory(at: logDir, withIntermediateDirectories: true)
        let logFileURL = logDir.appendingPathComponent("Lucid.log")
        if !FileManager.default.fileExists(atPath: logFileURL.path) {
            FileManager.default.createFile(atPath: logFileURL.path, contents: nil)
        }

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        proc.arguments = ["-m", "backend.server"]
        proc.currentDirectoryURL = projectDir

        var env = ProcessInfo.processInfo.environment
        env["PYTHONUNBUFFERED"] = "1"
        env["LC_ALL"] = "en_US.UTF-8"
        proc.environment = env

        if let fh = try? FileHandle(forWritingTo: logFileURL) {
            fh.seekToEndOfFile()
            let banner = "\n--- Lucid.app launched \(Date()) ---\n"
            if let d = banner.data(using: .utf8) { fh.write(d) }
            proc.standardOutput = fh
            proc.standardError = fh
        }

        do {
            try proc.run()
            backendProcess = proc
            didStartBackend = true
        } catch {
            DispatchQueue.main.async {
                self.showErrorScreen("Python arka plan sunucusu başlatılamadı: \(error.localizedDescription)")
            }
        }
    }

    private func stopBackendIfOwned() {
        guard didStartBackend, let proc = backendProcess, proc.isRunning else { return }
        proc.terminate()
        didStartBackend = false
    }

    private func checkServerReady(completion: @escaping (Bool) -> Void) {
        guard let healthURL = URL(string: "\(baseURLString)/api/health"),
              let statusURL = URL(string: "\(baseURLString)/api/status") else {
            completion(false)
            return
        }
        var req = URLRequest(url: healthURL)
        req.timeoutInterval = 1.8
        localSession.dataTask(with: req) { [weak self] _, resp, err in
            if err == nil, let code = (resp as? HTTPURLResponse)?.statusCode {
                if code == 200 {
                    DispatchQueue.main.async { completion(true) }
                    return
                }
                // Older backend without /api/health returns 404 — verify /api/status
                if code == 404, let self = self {
                    var req2 = URLRequest(url: statusURL)
                    req2.timeoutInterval = 2.5
                    self.localSession.dataTask(with: req2) { _, resp2, err2 in
                        let ok2 = err2 == nil && ((resp2 as? HTTPURLResponse)?.statusCode == 200)
                        DispatchQueue.main.async { completion(ok2) }
                    }.resume()
                    return
                }
            }
            DispatchQueue.main.async { completion(false) }
        }.resume()
    }

    private func waitForServer(attemptsLeft: Int) {
        if attemptsLeft <= 0 {
            showErrorScreen("Lucid yerel sunucusu (127.0.0.1:4789) 12 saniye içinde yanıt vermedi. Ayrıntılar için ~/Library/Logs/Lucid.log dosyasını kontrol edebilirsin.")
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            self?.checkServerReady { ready in
                guard let self = self else { return }
                if ready {
                    self.onServerReady()
                } else {
                    self.waitForServer(attemptsLeft: attemptsLeft - 1)
                }
            }
        }
    }

    private func onServerReady() {
        isServerReady = true
        if !webViewLoaded, let url = URL(string: baseURLString) {
            webViewLoaded = true
            webView.load(URLRequest(url: url))
        }
        refreshMenuBarStatus()
    }

    // MARK: - WKNavigationDelegate & WKUIDelegate

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }
        let host = url.host ?? ""
        let isLocal = (host == "127.0.0.1" || host == "localhost" || url.scheme == "about")

        if !isLocal {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        if url.path.hasPrefix("/api/export/") {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = "Lucid"
        alert.informativeText = message
        alert.addButton(withTitle: "Tamam")
        alert.beginSheetModal(for: window) { _ in completionHandler() }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = "Lucid"
        alert.informativeText = message
        alert.addButton(withTitle: "Tamam")
        alert.addButton(withTitle: "İptal")
        alert.beginSheetModal(for: window) { resp in
            completionHandler(resp == .alertFirstButtonReturn)
        }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = prompt
        let input = NSTextField(frame: NSRect(x: 0, y: 0, width: 320, height: 24))
        input.stringValue = defaultText ?? ""
        alert.accessoryView = input
        alert.addButton(withTitle: "Kaydet")
        alert.addButton(withTitle: "İptal")
        alert.beginSheetModal(for: window) { resp in
            completionHandler(resp == .alertFirstButtonReturn ? input.stringValue : nil)
        }
    }

    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { resp in
            completionHandler(resp == .OK ? panel.urls : nil)
        }
    }
}

let app = NSApplication.shared
let delegate = LucidAppDelegate()
app.delegate = delegate
app.run()
