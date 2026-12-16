import AppKit
import AVFoundation
import ImageIO

let pipeLock = NSLock()
let embedded = Bundle.main.object(forInfoDictionaryKey: "SkyDiveClient") as? Bool == true
var output = FileHandle.standardOutput
func send(_ packet: [String: String]) {
    guard var bytes = try? JSONSerialization.data(withJSONObject: packet) else { return }
    bytes.append(10)
    pipeLock.lock()
    defer { pipeLock.unlock() }
    output.write(bytes)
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
    let sentFrames = NSTextField(labelWithString: "")
    let voice = NSPopUpButton(frame: .zero, pullsDown: false)
    var provider = ""
    var voiceKey = ""
    let detail = NSTextField(wrappingLabelWithString: "")
    let user = NSTextField(labelWithString: "")
    let answer = NSTextField(labelWithString: "")
    let navigation = NSTextField()
    let screen = SharedDisplay()
    let standalone = embedded || CommandLine.arguments.contains("--screen")
    let command = NSTextField()
    let runTask = NSButton()
    let taskLabel = NSTextField(labelWithString: "电脑任务")
    let activity = NSTextField(labelWithString: "")
    let receipt = NSTextView()
    var approval: (id: String, window: NSWindow)?
    var running = false
    var hosted = false
    let bar = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 334, height: 48),
                      styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    let barText = NSTextField(labelWithString: "SkyDive")
    let hint = NSTextField(labelWithString: "点麦克风开始 · 尚未共享")
    let mic = NSButton()
    let expand = NSButton()
    let share = NSButton(checkboxWithTitle: "共享整个屏幕（含其他窗口和通知）", target: nil, action: nil)
    let clicks = NSButton(checkboxWithTitle: "允许语音跨应用点击", target: nil, action: nil)
    let scope = NSPopUpButton(frame: .zero, pullsDown: false)
    let toggle = NSButton()
    let stop = NSButton()
    let clickTag = Int64.random(in: 1...Int64.max)
    var pending: String?
    var marker: NSPanel?
    var requestedAccessibility = false
    var connected = false, paused = false, finished = false
    var monitor: Any?
    var bounds = CGRect.zero
    var anchor: CGPoint?

    func showBar() {
        bar.isFloatingPanel = true
        bar.isReleasedWhenClosed = false
        bar.backgroundColor = .clear
        bar.isOpaque = false
        bar.level = .statusBar
        bar.hasShadow = true
        bar.hidesOnDeactivate = false
        bar.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        let bg = NSVisualEffectView(frame: bar.contentView!.bounds)
        bg.material = .popover
        bg.state = .active
        bg.wantsLayer = true
        bg.layer?.cornerRadius = 24
        bg.layer?.masksToBounds = true
        bar.contentView = bg
        let exit = NSButton()
        func control(_ button: NSButton, _ x: Int, _ icon: String, _ title: String, _ action: Selector) {
            button.frame = NSRect(x: x, y: 6, width: 36, height: 36)
            button.isBordered = false
            button.image = NSImage(systemSymbolName: icon, accessibilityDescription: title)
            button.toolTip = title
            button.target = self
            button.action = action
            bg.addSubview(button)
        }
        control(mic, 6, "mic.fill", "语音设置", #selector(barMic))
        mic.contentTintColor = .systemBlue
        mic.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 17, weight: .medium)
        control(expand, 254, "chevron.down", "展开或收起", #selector(toggleDetails))
        control(exit, 290, "xmark", "结束并退出", #selector(finish))
        barText.frame = NSRect(x: 48, y: 23, width: 202, height: 19)
        barText.font = .systemFont(ofSize: 13, weight: .semibold)
        hint.frame = NSRect(x: 48, y: 6, width: 202, height: 17)
        hint.font = .systemFont(ofSize: 11.5)
        hint.textColor = .secondaryLabelColor
        for label in [barText, hint] {
            label.usesSingleLineMode = true
            label.lineBreakMode = .byTruncatingTail
            bg.addSubview(label)
        }
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        positionBar()
        NotificationCenter.default.addObserver(self, selector: #selector(positionBar),
            name: NSApplication.didChangeScreenParametersNotification, object: nil)
        bar.orderFrontRegardless()
    }

    @objc func positionBar() {
        guard let area = (bar.screen ?? NSScreen.main)?.visibleFrame else { return }
        bar.setFrameTopLeftPoint(NSPoint(x: area.midX - bar.frame.width / 2, y: area.maxY - 8))
        window.setFrameTopLeftPoint(NSPoint(x: area.midX - window.frame.width / 2, y: bar.frame.minY - 8))
    }

    func details(_ show: Bool) {
        guard standalone, approval == nil else { return }
        expand.image = NSImage(systemSymbolName: show ? "chevron.up" : "chevron.down", accessibilityDescription: show ? "收起" : "展开")
        if show {
            positionBar()
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        } else { window.orderOut(nil) }
    }
    @objc func toggleDetails() { details(!window.isVisible) }
    @objc func barMic() {
        if connected { startOrPause() } else { details(true) }
    }

    func show(_ info: [String: String]) {
        provider = info["provider"] ?? "实时语音服务"
        voiceKey = "SkyDive.realtimeVoice." + (info["providerID"] ?? "default")
        let live = info["mode"] == "background"
        window.setContentSize(NSSize(width: 450, height: standalone ? 530 : live ? 386 : 318))
        window.title = "DSH-SkyDive   ·   \(provider)   ·   " + (live ? "后台操作" : "仅预览")
        window.delegate = self
        window.level = .floating
        window.hidesOnDeactivate = false
        window.isReleasedWhenClosed = false
        let title = NSTextField(labelWithString: (info["app"] ?? "") + "    /    窗口 " + (info["windowId"] ?? ""))
        title.font = .boldSystemFont(ofSize: 15)
        title.lineBreakMode = .byTruncatingMiddle
        detail.stringValue = "麦克风、画面和控件文字将发给 \(provider)，可能计费。\n" +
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
            view.frame = NSRect(x: x, y: y + (standalone ? 212 : 0), width: w, height: h)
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
            hosted = info["hosted"] == "yes"
            window.title = "SkyDive"
            title.stringValue = "实时语音"
            detail.stringValue = "麦克风和整屏（含通知）将发给 \(provider)，可能计费。\n允许操作后可提前打开应用、搜索、点击或交给 DSH。\n接管时仍在共享，点「结束」停止共享。"
            share.state = .on
            share.isEnabled = false
            share.title = "整屏共享（含通知）"
            clicks.title = "允许语音操作电脑"
            clicks.state = .on
            clicks.target = self
            clicks.action = #selector(updateChoice)
            put(clicks, 20, 184, 206, 26)
            scope.addItems(withTitles: ["全局任务 · 跨应用", "单窗优先 · 快速操作"])
            scope.selectItem(at: hosted ? 1 : 0)
            scope.target = self
            scope.action = #selector(updateChoice)
            scope.setAccessibilityLabel("语音电脑任务模式")
            scope.toolTip = "全局任务可操作多个应用。单窗优先让已知应用直接执行。"
            if !hosted {
                scope.addItem(withTitle: "语音直达 · 每句执行")
                detail.stringValue = "麦克风和整屏（含通知）将发给 \(provider)，可能计费。\n默认允许操作所有应用，说完前可先打开应用。\n取消勾选可仅看屏。点「结束」停止共享。"
            }
            put(scope, 242, 179, 192, 32)
            activity.font = .systemFont(ofSize: 12, weight: .medium)
            activity.textColor = .secondaryLabelColor
            activity.lineBreakMode = .byTruncatingTail
            put(activity, 20, 151, 410, 22)
            toggle.keyEquivalent = ""
            taskLabel.font = .boldSystemFont(ofSize: 14)
            taskLabel.lineBreakMode = .byTruncatingTail
            command.placeholderString = "直接输入任务交给 DSH，无需共享屏幕"
            command.usesSingleLineMode = true
            command.target = self
            command.action = #selector(submitTask)
            runTask.title = "执行"
            runTask.target = self
            runTask.action = #selector(submitTask)
            runTask.bezelStyle = .rounded
            let rule = NSBox()
            rule.boxType = .separator
            let scroll = NSScrollView()
            scroll.hasVerticalScroller = true
            scroll.autohidesScrollers = true
            scroll.drawsBackground = false
            receipt.isEditable = false
            receipt.isSelectable = true
            receipt.drawsBackground = false
            receipt.font = .systemFont(ofSize: 12)
            receipt.textColor = .secondaryLabelColor
            receipt.string = "执行进度、结果和待确认的草稿会显示在这里。"
            receipt.autoresizingMask = [.width]
            receipt.textContainer?.widthTracksTextView = true
            receipt.textContainer?.lineFragmentPadding = 0
            put(rule, 20, 0, 410, 1)
            put(taskLabel, 20, -41, 410, 24)
            put(command, 20, -81, 320, 30)
            put(runTask, 344, -84, 90, 35)
            put(scroll, 20, -195, 410, 100)
            receipt.frame = scroll.contentView.bounds
            scroll.documentView = receipt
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
        answer.stringValue = "语音和字幕由 \(provider) 提供"
        answer.textColor = .secondaryLabelColor
        put(user, 20, 119, 410, 22)
        put(answer, 20, 93, 410, 22)
        put(status, 20, 62, standalone ? 277 : 410, 22)
        if standalone {
            sentFrames.font = .monospacedDigitSystemFont(ofSize: 11, weight: .regular)
            sentFrames.textColor = .secondaryLabelColor
            sentFrames.alignment = .right
            sentFrames.toolTip = "本次会话已发出的屏幕帧数。模型的工具调用和 DSH 执行回执单独显示。"
            put(sentFrames, 300, 62, 130, 22)
        }
        if let json = info["voices"],
           let presets = try? JSONDecoder().decode([[String: String]].self, from: Data(json.utf8)), !presets.isEmpty {
            let saved = UserDefaults.standard.string(forKey: voiceKey)
            for preset in presets {
                guard let id = preset["id"], let label = preset["label"] else { continue }
                voice.addItem(withTitle: label)
                voice.lastItem?.representedObject = id
                if saved == id { voice.select(voice.lastItem) }
            }
            let caption = NSTextField(labelWithString: "音色")
            caption.textColor = .secondaryLabelColor
            caption.font = .systemFont(ofSize: 12)
            voice.toolTip = "开始前选择回复音色，连接成功后会记住选择"
            voice.setAccessibilityLabel("回复音色")
            put(caption, 20, 21, 28, 20)
            put(voice, 48, 14, 108, 34)
        }
        put(toggle, 158, 14, 150, 35)
        put(stop, 310, 14, 124, 35)
        screen.selected = { [weak self] ok in
            guard let self, !self.finished else { return }
            if ok {
                self.window.title = "SkyDive   ·   整屏共享" + (self.clicks.state == .on ? "   ·   允许操作" : "")
                self.microphone()
            } else {
                self.retry("未选择屏幕，未连接")
            }
        }
        screen.ended = { [weak self] in self?.finish() }
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(finish),
            name: NSWorkspace.screensDidSleepNotification, object: nil)
        if standalone {
            if info["providerID"] == nil {
                detail.stringValue = "尚未选择全双工模型。请配置 ~/.dsh/skydive-realtime.json 后重新打开。\n仍可在下方输入文字任务。"
                user.stringValue = "麦克风与屏幕共享未开启"
                answer.stringValue = ""
                status.stringValue = "仅文字任务"
                activity.stringValue = ""
                toggle.title = "未配置语音服务"
                for button in [toggle, clicks, share] { button.isEnabled = false }
                scope.isEnabled = false
            }
            showBar()
            return
        }
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    var voiceMode: String {
        if clicks.state == .off { return "off" }
        return scope.indexOfSelectedItem == 2 ? "direct" : scope.indexOfSelectedItem == 0 ? "global" : "auto"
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
        scope.isEnabled = clicks.state == .on
        activity.stringValue = clicks.state == .off ? "仅看屏 · 未启用电脑工具" :
            voiceMode == "direct" ? "每句转写直接交给 DSH" : "等待语音任务"
        if connected {
            guard !hosted else { return }
            cancelPoint()
            send(["event": "scope", "mode": voiceMode])
            window.title = "SkyDive   ·   整屏共享" + (clicks.state == .on ? "   ·   允许操作" : "")
            setPaused(paused)
            return
        }
        toggle.title = voiceMode == "direct" ? "开始逐句执行" : clicks.state == .on ? "开始并允许操作" : "仅看屏和对话"
    }

    @objc func submitTask() {
        if running {
            if connected && !paused { startOrPause() }
            send(["event": "cancel"])
            return
        }
        let text = command.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.utf16.count <= 2000 else {
            taskLabel.stringValue = "请输入 1 至 2000 字的任务"
            return
        }
        if connected && !paused { startOrPause() }
        send(["event": "task", "text": text])
    }

    func taskUpdate(_ info: [String: String]) {
        if let value = info["activity"] { activity.stringValue = value }
        if let task = info["task"] { taskLabel.stringValue = task }
        if let task = info["task"] { hint.stringValue = task }
        if let value = info["running"] {
            running = value == "yes"
            runTask.title = running ? "停止" : "执行"
            command.isEnabled = !running
        }
        if let result = info["result"] {
            receipt.string = result
            receipt.textColor = .labelColor
            receipt.scrollToBeginningOfDocument(nil)
        }
        if let id = info["dismiss"], approval?.id == id, let sheet = approval?.window {
            approval = nil
            window.endSheet(sheet, returnCode: .cancel)
        }
        guard let id = info["approval"], let detail = info["detail"], approval == nil else { return }
        details(true)
        let alert = NSAlert()
        let choices = info["choices"].flatMap { try? JSONDecoder().decode([String].self, from: Data($0.utf8)) }
        let selector = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 325, height: 30))
        if let choices {
            selector.addItems(withTitles: choices)
            alert.accessoryView = selector
        }
        alert.messageText = choices == nil ? "允许本次电脑操作？" : "选择目标窗口"
        alert.informativeText = detail
        alert.addButton(withTitle: "取消")
        alert.addButton(withTitle: choices == nil ? "允许一次" : "选择")
        approval = (id, alert.window)
        alert.beginSheetModal(for: window) { [weak self] response in
            guard let self, self.approval?.id == id, !self.finished else { return }
            self.approval = nil
            send(["event": "approval", "id": id, "allow": response == .alertSecondButtonReturn ? "yes" : "no",
                  "choice": String(selector.indexOfSelectedItem)])
        }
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
        if !standalone && clicks.state == .on && !AXIsProcessTrusted() {
            let option = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
            _ = AXIsProcessTrustedWithOptions([option: true] as CFDictionary)
            status.stringValue = "请在辅助功能中允许此面板后再点开始，或关闭点击。"
            return
        }
        share.isEnabled = false
        clicks.isEnabled = false
        scope.isEnabled = false
        navigation.isEnabled = false
        voice.isEnabled = false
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
        voice.isEnabled = true
        share.isEnabled = !standalone
        clicks.isEnabled = share.state == .on
        scope.isEnabled = standalone && clicks.state == .on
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
                    self.status.stringValue = "正在连接 \(self.provider)…"
                    var options = ["event": "start", "earlyButton": button,
                          "video": self.share.state == .on ? "display" : "window",
                          "clicks": self.clicks.state == .on ? "yes" : "no"]
                    options["voice"] = self.voice.selectedItem?.representedObject as? String
                    if self.standalone && self.clicks.state == .on {
                        options["scope"] = self.voiceMode
                    }
                    send(options)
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
        if standalone {
            let mode = voiceMode == "direct" ? "每句执行" : clicks.state == .off ? "仅看屏" : scope.indexOfSelectedItem == 0 ? "全局任务" : "单窗优先"
            barText.stringValue = value ? "SkyDive  ·  已接管" : "SkyDive  ·  " + mode
            hint.stringValue = value ? "仍在共享 · 点右侧 × 结束" :
                clicks.state == .off ? "正在聆听 · 未启用语音操作" : "正在聆听 · 可随时打断"
            mic.image = NSImage(systemSymbolName: value ? "play.fill" : "pause.fill",
                                accessibilityDescription: value ? "继续" : "接管")
            mic.toolTip = value ? "继续" : "接管"
        }
    }

    func handle(_ info: [String: String]) {
        guard !finished else { return }
        if info["app"] != nil { show(info) }
        if standalone { taskUpdate(info) }
        if let count = info["sentFrames"] {
            sentFrames.stringValue = "画面已发 " + count + " 帧"
        }
        if info["display"] != nil && connected && share.state == .on { screen.frame() }
        if info["cancelPoint"] != nil { cancelPoint() }
        if let token = info["point"] { point(token, info) }
        if info["ready"] != nil {
            connected = true
            if let id = voice.selectedItem?.representedObject as? String {
                UserDefaults.standard.set(id, forKey: voiceKey)
            }
            toggle.isEnabled = true
            user.stringValue = ""
            answer.stringValue = ""
            user.textColor = .labelColor
            answer.textColor = .labelColor
            audio.begin()
            if standalone && !hosted {
                clicks.isEnabled = true
                scope.isEnabled = clicks.state == .on
            }
            setPaused(false)
            if standalone { details(false) }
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
        if let value = info["user"] {
            user.stringValue = "你    " + value
            if !paused { hint.stringValue = value }
        }
        if let value = info["answer"] { answer.stringValue = "助手    " + value }
        if !paused, let value = info["status"] {
            status.stringValue = value
            if !running { hint.stringValue = value }
        }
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
              let location = screen.point(x: x, y: y) else { reject(); return }
        if !AXIsProcessTrusted() {
            if !requestedAccessibility {
                requestedAccessibility = true
                let option = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
                _ = AXIsProcessTrustedWithOptions([option: true] as CFDictionary)
            }
            taskLabel.stringValue = "单击需要在系统设置中允许 SkyDive 辅助功能"
            send(["event": "point", "id": token, "status": "needs-accessibility"])
            return
        }
        guard let owner = permittedTarget(location) else { reject(); return }
        let routeToHost = !standalone || hosted
        let frame = routeToHost ? nil : targetWindow(location, owner)?.bounds
        let cue = ClickCue.panel(at: location, window: frame, display: screen.area)
        marker?.orderOut(nil)
        marker = cue
        cue.orderFrontRegardless()
        pending = token
        status.stringValue = "准备点击蓝圈位置 · 按 Esc 结束"
        // A DSH target goes through a second, window-scoped authorization
        // and hit check. Start that work immediately; keep the visual cue.
        DispatchQueue.main.asyncAfter(deadline: .now() + (routeToHost ? 0 : 0.65)) {
            guard self.pending == token else { return }
            self.pending = nil
            // Remove our own overlay before the final accessibility hit test.
            cue.orderOut(nil)
            self.marker = nil
            guard !self.finished, !self.paused, self.screen.point(x: x, y: y) == location,
                  let element = permittedTarget(location), CFEqual(owner, element) else { reject(); return }
            func flash(_ duration: Double) {
                self.marker = cue
                cue.orderFrontRegardless()
                DispatchQueue.main.asyncAfter(deadline: .now() + duration) {
                    cue.orderOut(nil)
                    if self.marker === cue { self.marker = nil }
                }
            }
            if routeToHost {
                guard var hit = windowAt(location, element) else { reject(); return }
                flash(0.65)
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
            (cue.contentView as? ClickCue)?.press()
            flash(0.18)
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
app.setActivationPolicy(embedded ? .regular : .accessory)
let host = Process()
if embedded {
    let home = FileManager.default.homeDirectoryForCurrentUser.path
    let candidates = [home + "/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node",
                      "/opt/homebrew/bin/node", "/usr/local/bin/node"]
    let menu = NSMenu()
    let program = menu.addItem(withTitle: "SkyDive", action: nil, keyEquivalent: "")
    program.submenu = NSMenu(title: "SkyDive")
    program.submenu?.addItem(withTitle: "退出 SkyDive", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    let edit = menu.addItem(withTitle: "编辑", action: nil, keyEquivalent: "")
    edit.submenu = NSMenu(title: "编辑")
    for (title, action, key) in [("剪切", "cut:", "x"), ("复制", "copy:", "c"),
                                  ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a")] {
        edit.submenu?.addItem(withTitle: title, action: NSSelectorFromString(action), keyEquivalent: key)
    }
    app.mainMenu = menu
    do {
        guard let node = candidates.first(where: FileManager.default.isExecutableFile(atPath:)),
              let resources = Bundle.main.resourceURL else { throw CocoaError(.fileNoSuchFile) }
        host.executableURL = URL(fileURLWithPath: node)
        host.arguments = [resources.appendingPathComponent("src/realtime/standalone.js").path, "--embedded"]
        host.currentDirectoryURL = resources
        let input = Pipe(), replies = Pipe()
        host.standardInput = input
        host.standardOutput = replies
        try host.run()
        output = input.fileHandleForWriting
        guard dup2(replies.fileHandleForReading.fileDescriptor, STDIN_FILENO) != -1 else {
            host.terminate()
            throw CocoaError(.fileReadUnknown)
        }
    } catch {
        let alert = NSAlert()
        alert.messageText = "无法连接本机运行环境"
        alert.informativeText = "请安装 DeepSeek Harness 或 Node.js 22 以上版本。"
        alert.runModal()
        exit(1)
    }
}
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
