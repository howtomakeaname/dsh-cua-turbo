import AppKit
import AVFoundation
import ImageIO

let pipeLock = NSLock()
func send(_ packet: [String: String]) {
    guard var bytes = try? JSONSerialization.data(withJSONObject: packet) else { return }
    bytes.append(10)
    pipeLock.lock()
    defer { pipeLock.unlock() }
    FileHandle.standardOutput.write(bytes)
}

// Window mode encodes only the attachment provided by DSH.
func compress(_ input: String) {
    guard let data = Data(base64Encoded: input),
          let source = CGImageSourceCreateWithData(data as CFData, nil),
          let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 1280
          ] as CFDictionary) else { send(["event": "imageError"]); return }
    encodeJPEG(image)
}

func encodeJPEG(_ image: CGImage) {
    let bitmap = NSBitmapImageRep(cgImage: image)
    for quality in [0.75, 0.52, 0.35] {
        if let jpeg = bitmap.representation(using: .jpeg, properties: [.compressionFactor: quality]),
           jpeg.count <= 650000 {
            send(["event": "jpeg", "data": jpeg.base64EncodedString()])
            return
        }
    }
    send(["event": "imageError"])
}

final class RealtimePanel: NSObject, NSWindowDelegate {
    let window = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 450, height: 252),
                         styleMask: [.titled, .closable], backing: .buffered, defer: false)
    var audio = DuplexAudio()
    var idleTitle = ""
    let status = NSTextField(labelWithString: "")
    let detail = NSTextField(wrappingLabelWithString: "")
    let user = NSTextField(labelWithString: "")
    let answer = NSTextField(labelWithString: "")
    let navigation = NSTextField()
    let screen = SharedDisplay()
    let standalone = CommandLine.arguments.contains("--screen")
    let share = NSButton(checkboxWithTitle: "共享整个屏幕（含其他窗口和通知）", target: nil, action: nil)
    let clicks = NSButton(checkboxWithTitle: "允许语音跨应用点击", target: nil, action: nil)
    let toggle = NSButton()
    let stop = NSButton()
    let clickTag = Int64.random(in: 1...Int64.max)
    var pending: String?
    var marker: NSPanel?
    var connected = false, paused = false, finished = false
    var monitor: Any?
    var bounds = CGRect.zero
    var anchor: CGPoint?

    func show(_ info: [String: String]) {
        let live = info["mode"] == "background"
        window.setContentSize(NSSize(width: 450, height: live ? 386 : 318))
        window.title = "DSH-SkyDive   ·   SeedRealtime   ·   " + (live ? "后台操作" : "仅预览")
        window.delegate = self
        window.level = .floating
        window.hidesOnDeactivate = false
        window.isReleasedWhenClosed = false
        let title = NSTextField(labelWithString: (info["app"] ?? "") + "    /    窗口 " + (info["windowId"] ?? ""))
        title.font = .boldSystemFont(ofSize: 15)
        title.lineBreakMode = .byTruncatingMiddle
        detail.stringValue = "麦克风、窗口图像和控件文字将发至豆包，按时长计费。\n" +
          (live ? "允许语音操作及本地改口切换按钮。操作无法自动撤销。" : "仅预览，不执行操作。") +
          "\n接管会暂停操作，仍在共享。结束会话可停止共享。"
        detail.textColor = .secondaryLabelColor
        status.stringValue = "尚未连接"
        status.lineBreakMode = .byTruncatingTail
        status.usesSingleLineMode = true
        status.font = .systemFont(ofSize: 12)
        status.textColor = .systemBlue
        toggle.title = live ? "开始并允许操作" : "开始预览"
        stop.title = "结束 (Esc)"
        toggle.keyEquivalent = "\r"
        stop.keyEquivalent = "\u{1b}"
        for (button, action) in [(toggle, #selector(startOrPause)), (stop, #selector(finish))] {
            button.bezelStyle = .rounded
            button.target = self
            button.action = action
        }
        for field in [user, answer] {
            field.lineBreakMode = .byTruncatingHead
            field.usesSingleLineMode = true
        }
        func put(_ view: NSView, _ x: Int, _ y: Int, _ w: Int, _ h: Int) {
            view.frame = NSRect(x: x, y: y, width: w, height: h)
            window.contentView?.addSubview(view)
        }
        if live {
            share.title = "共享整个屏幕（含通知）"
            share.target = self
            share.action = #selector(updateChoice)
            clicks.target = self
            clicks.action = #selector(updateChoice)
            clicks.isEnabled = false
            put(clicks, 234, 249, 200, 26)
        }
        if standalone {
            window.title = "DSH-SkyDive   ·   实时语音"
            title.stringValue = "语音看屏"
            detail.stringValue = "麦克风和所选屏幕（含通知）将发送给豆包，按时长计费。\n直接说话即可。接管时仍在共享，点「结束」停止共享。"
            share.state = .on
            share.isEnabled = false
            share.title = "整屏共享（含通知）"
            clicks.target = self
            clicks.action = #selector(updateChoice)
            put(clicks, 20, 184, 230, 26)
            let tip = NSTextField(labelWithString: "未勾选时只看屏和对话")
            tip.textColor = .secondaryLabelColor
            tip.font = .systemFont(ofSize: 12)
            put(tip, 250, 184, 180, 22)
            updateChoice()
        }
        if !standalone { put(share, 20, live ? 249 : 181, live ? 210 : 410, 26) }
        idleTitle = window.title
        put(title, 20, live ? 345 : 277, 410, 24)
        put(detail, 20, live ? 280 : 212, 410, 60)
        if live {
            let label = NSTextField(labelWithString: "允许提前点击")
            navigation.placeholderString = "可选，填入完整导航按钮名，如「查看详情」"
            navigation.usesSingleLineMode = true
            let hint = NSTextField(labelWithString: "说「现在点击查看详情，然后…」时可在说完前执行。留空关闭。")
            hint.font = .systemFont(ofSize: 12)
            hint.textColor = .secondaryLabelColor
            put(label, 20, 181, 90, 22)
            put(navigation, 111, 181, 319, 25)
            put(hint, 20, 151, 410, 22)
        }
        let divider = NSBox()
        divider.boxType = .separator
        put(divider, 20, 146, 410, 1)
        user.stringValue = "开始后可以随时说话或打断"
        user.textColor = .secondaryLabelColor
        answer.stringValue = "语音和字幕由 SeedRealtime 提供"
        answer.textColor = .secondaryLabelColor
        put(user, 20, 119, 410, 22)
        put(answer, 20, 93, 410, 22)
        put(status, 20, 62, 410, 22)
        put(toggle, 158, 14, 150, 35)
        put(stop, 310, 14, 124, 35)
        screen.selected = { [weak self] ok in
            guard let self, !self.finished else { return }
            if ok {
                self.window.title = "DSH-SkyDive   ·   整屏共享" + (self.clicks.state == .on ? "   ·   允许点击" : "")
                self.microphone()
            } else {
                self.retry("未选择屏幕，未连接")
            }
        }
        screen.ended = { [weak self] in self?.finish() }
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(finish),
            name: NSWorkspace.screensDidSleepNotification, object: nil)
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    @objc func updateChoice() {
        if !standalone {
            clicks.isEnabled = share.state == .on
            if !clicks.isEnabled { clicks.state = .off }
            navigation.isEnabled = clicks.state == .off
            if !navigation.isEnabled { navigation.stringValue = "" }
            toggle.title = clicks.state == .on ? "开始跨应用点击" : "开始并允许操作"
            return
        }
        toggle.title = clicks.state == .on ? "开始并允许点击" : "开始语音看屏"
    }

    @objc func startOrPause() {
        if connected {
            setPaused(!paused)
            send(["event": paused ? "pause" : "resume"])
            return
        }
        let button = navigation.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard button.isEmpty || button.range(of: #"^(打开|查看|展开|转到)[\p{L}\p{N}]{1,16}$"#,
                                               options: .regularExpression) != nil else {
            status.stringValue = "请填写以打开、查看、展开或转到开头的按钮名，或留空。"
            return
        }
        if clicks.state == .on && !AXIsProcessTrusted() {
            let option = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
            _ = AXIsProcessTrustedWithOptions([option: true] as CFDictionary)
            status.stringValue = "请在辅助功能中允许此面板后再点开始，或关闭点击。"
            return
        }
        share.isEnabled = false
        clicks.isEnabled = false
        navigation.isEnabled = false
        toggle.isEnabled = false
        if share.state == .on {
            status.stringValue = "请在系统选择器中选择一块屏幕…"
            screen.choose()
        } else { microphone() }
    }

    func retry(_ message: String) {
        window.title = idleTitle
        status.stringValue = message
        toggle.isEnabled = true
        share.isEnabled = !standalone
        clicks.isEnabled = share.state == .on
        navigation.isEnabled = clicks.state == .off
    }

    func microphone() {
        let button = navigation.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        status.stringValue = "正在检查麦克风权限…"
        AVCaptureDevice.requestAccess(for: .audio) { granted in
            DispatchQueue.main.async {
                guard !self.finished else { return }
                guard granted else { self.screen.stop(); self.retry("请在系统设置中允许麦克风后重试。"); return }
                do {
                    try self.audio.prepare()
                    self.status.stringValue = "正在连接豆包…"
                    send(["event": "start", "earlyButton": button,
                          "video": self.share.state == .on ? "display" : "window",
                          "clicks": self.clicks.state == .on ? "yes" : "no"])
                } catch {
                    self.screen.stop()
                    self.audio.stop()
                    let code = (error as NSError).code
                    self.audio = DuplexAudio()
                    self.retry("音频启动失败（\(code)）。请检查输入输出设备，点开始重试。")
                }
            }
        }
    }

    func setPaused(_ value: Bool) {
        paused = value
        if paused { cancelPoint() }
        anchor = nil
        audio.flush()
        toggle.title = value ? "继续操作" : "接管"
        status.stringValue = value ? "已接管 · 仍在共享音视频" : "正在聆听 · 可直接说话"
    }

    func handle(_ info: [String: String]) {
        guard !finished else { return }
        if info["app"] != nil { show(info) }
        if info["display"] != nil && connected && share.state == .on { screen.frame() }
        if info["cancelPoint"] != nil { cancelPoint() }
        if let token = info["point"] { point(token, info) }
        if info["ready"] != nil {
            connected = true
            toggle.isEnabled = true
            user.stringValue = ""
            answer.stringValue = ""
            user.textColor = .labelColor
            answer.textColor = .labelColor
            audio.begin()
            setPaused(false)
            if !audio.voiceProcessing {
                status.stringValue = "正在聆听 · 兼容模式，建议戴耳机避免回声"
            }
            monitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .mouseMoved, .keyDown]) { [weak self] event in
                guard let self else { return }
                if event.type == .keyDown {
                    if event.keyCode == 53 { self.finish() }
                    return
                }
                guard !self.paused, let point = event.cgEvent?.location else { return }
                if self.standalone || self.clicks.state == .on {
                    if event.type != .mouseMoved && event.cgEvent?.getIntegerValueField(.eventSourceUserData) != self.clickTag {
                        self.cancelPoint()
                    }
                    return
                }
                guard self.bounds.contains(point) else { self.anchor = nil; return }
                if event.type == .mouseMoved {
                    let origin = self.anchor ?? point
                    self.anchor = origin
                    if hypot(point.x - origin.x, point.y - origin.y) < 36 { return }
                }
                self.startOrPause()
            }
        }
        if let rect = info["bounds"] { bounds = NSRectFromString(rect) }
        if info["flush"] != nil { audio.flush() }
        if let value = info["paused"] { setPaused(value == "yes") }
        if let value = info["user"] { user.stringValue = "你    " + value }
        if let value = info["answer"] { answer.stringValue = "助手    " + value }
        if !paused, let value = info["status"] { status.stringValue = value }
        if !paused, let sound = info["play"] { audio.play(sound) }
    }

    func cancelPoint() {
        marker?.orderOut(nil)
        marker = nil
        if let id = pending { send(["event": "point", "id": id, "status": "interrupted"]) }
        pending = nil
    }

    func point(_ token: String, _ info: [String: String]) {
        func reject() { send(["event": "point", "id": token, "status": "blocked"]) }
        guard connected, !paused, pending == nil, share.state == .on, clicks.state == .on,
              let x = Int(info["x"] ?? ""), let y = Int(info["y"] ?? ""),
              let location = screen.point(x: x, y: y), let owner = permittedTarget(location) else { reject(); return }
        let top = CGDisplayBounds(CGMainDisplayID()).height
        let frame = NSRect(x: location.x - 16, y: top - location.y - 16, width: 32, height: 32)
        let ring = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        ring.isOpaque = false
        ring.backgroundColor = .clear
        ring.ignoresMouseEvents = true
        ring.level = .statusBar
        ring.contentView?.wantsLayer = true
        ring.contentView?.layer?.cornerRadius = 16
        ring.contentView?.layer?.borderWidth = 3
        ring.contentView?.layer?.borderColor = NSColor.systemBlue.cgColor
        ring.orderFrontRegardless()
        marker = ring
        pending = token
        status.stringValue = "准备点击蓝圈位置 · 按 Esc 结束"
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.65) {
            guard self.pending == token else { return }
            self.marker?.orderOut(nil)
            self.marker = nil
            self.pending = nil
            guard !self.finished, !self.paused, self.screen.point(x: x, y: y) == location,
                  let element = permittedTarget(location), CFEqual(owner, element) else { reject(); return }
            if !self.standalone {
                guard var hit = windowAt(location, element) else { reject(); return }
                hit["event"] = "point"
                hit["id"] = token
                hit["status"] = "target"
                send(hit)
                return
            }
            guard let down = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: location, mouseButton: .left),
                  let up = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: location, mouseButton: .left)
            else { reject(); return }
            for event in [down, up] {
                event.setIntegerValueField(.eventSourceUserData, value: self.clickTag)
                event.setIntegerValueField(.mouseEventClickState, value: 1)
                event.post(tap: .cghidEventTap)
            }
            send(["event": "point", "id": token, "status": "dispatched"])
        }
    }

    @objc func finish() {
        guard !finished else { return }
        finished = true
        if let monitor { NSEvent.removeMonitor(monitor) }
        cancelPoint()
        screen.stop()
        send(["event": "finish"])
        audio.stop()
        NSApp.terminate(nil)
    }
    func windowShouldClose(_ sender: NSWindow) -> Bool { finish(); return false }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let panel = RealtimePanel()
let frames = DispatchQueue(label: "realtime.frames")
DispatchQueue.global().async {
    while let line = readLine(), let data = line.data(using: .utf8),
          let packet = (try? JSONSerialization.jsonObject(with: data)) as? [String: String] {
        if let image = packet["encode"] {
            frames.async { autoreleasepool { compress(image) } }
        } else {
            DispatchQueue.main.async { panel.handle(packet) }
        }
    }
    DispatchQueue.main.async { panel.audio.stop(); app.terminate(nil) }
}
app.run()
