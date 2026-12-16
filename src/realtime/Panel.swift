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

// The host supplies only its authorized window attachment. Never capture the display.
func compress(_ input: String) {
    guard let data = Data(base64Encoded: input),
          let source = CGImageSourceCreateWithData(data as CFData, nil),
          let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 1280
          ] as CFDictionary) else { send(["event": "imageError"]); return }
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
    let audio = DuplexAudio()
    let status = NSTextField(labelWithString: "")
    let detail = NSTextField(wrappingLabelWithString: "")
    let user = NSTextField(labelWithString: "")
    let answer = NSTextField(labelWithString: "")
    let navigation = NSTextField()
    let toggle = NSButton()
    let stop = NSButton()
    var connected = false, paused = false, finished = false
    var monitor: Any?
    var bounds = CGRect.zero
    var anchor: CGPoint?

    func show(_ info: [String: String]) {
        let live = info["mode"] == "background"
        if live { window.setContentSize(NSSize(width: 450, height: 320)) }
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
        status.textColor = .systemBlue
        toggle.title = live ? "开始并允许操作" : "开始预览"
        stop.title = "结束 (Esc)"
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
        put(title, 20, live ? 279 : 211, 410, 24)
        put(detail, 20, live ? 213 : 145, 410, 60)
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
        put(user, 20, 119, 410, 22)
        put(answer, 20, 93, 410, 22)
        put(status, 20, 62, 410, 22)
        put(toggle, 158, 14, 150, 35)
        put(stop, 310, 14, 124, 35)
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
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
        navigation.isEnabled = false
        toggle.isEnabled = false
        status.stringValue = "正在检查麦克风权限…"
        AVCaptureDevice.requestAccess(for: .audio) { granted in
            DispatchQueue.main.async {
                guard !self.finished else { return }
                guard granted else { self.status.stringValue = "没有麦克风权限，请结束会话。"; return }
                do {
                    try self.audio.prepare()
                    self.status.stringValue = "正在连接，等待 DSH 授权…"
                    send(["event": "start", "earlyButton": button])
                } catch {
                    self.audio.stop()
                    self.status.stringValue = "无法启动双工音频，请检查输入和输出设备。"
                }
            }
        }
    }

    func setPaused(_ value: Bool) {
        paused = value
        anchor = nil
        audio.flush()
        toggle.title = value ? "继续操作" : "接管"
        status.stringValue = value ? "已接管 · 仍在共享音视频" : "正在聆听 · 可直接说话"
    }

    func handle(_ info: [String: String]) {
        guard !finished else { return }
        if info["app"] != nil { show(info) }
        if info["ready"] != nil {
            connected = true
            toggle.isEnabled = true
            audio.begin()
            setPaused(false)
            monitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .mouseMoved]) { [weak self] event in
                guard let self, !self.paused, let point = event.cgEvent?.location else { return }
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

    @objc func finish() {
        guard !finished else { return }
        finished = true
        if let monitor { NSEvent.removeMonitor(monitor) }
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
