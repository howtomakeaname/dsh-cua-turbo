import AppKit
import ScreenCaptureKit
import CoreImage

// Only the system picker supplies a filter. Never substitute the main display
// on cancellation or when a selected display is unplugged.
final class SharedDisplay: NSObject, SCContentSharingPickerObserver, SCStreamDelegate, SCStreamOutput {
    private let picker = SCContentSharingPicker.shared
    private let queue = DispatchQueue(label: "realtime.display")
    private let context = CIContext()
    private var stream: SCStream?
    private var lastImage: CGImage?
    private var waiting = false
    private var selecting = false
    private var display: CGDirectDisplayID?
    private var area = CGRect.zero
    var selected: ((Bool) -> Void)?
    var ended: (() -> Void)?

    func choose() {
        var config = SCContentSharingPickerConfiguration()
        config.allowedPickerModes = [.singleDisplay]
        config.allowsChangingSelectedContent = false
        picker.defaultConfiguration = config
        picker.add(self)
        picker.isActive = true
        selecting = true
        picker.present()
    }

    func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) {
        DispatchQueue.main.async { self.cancel() }
    }

    func contentSharingPickerStartDidFailWithError(_ error: Error) {
        DispatchQueue.main.async { self.cancel() }
    }

    private func cancel() {
        guard selecting else { return }
        selecting = false
        stop()
        selected?(false)
    }

    func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter, for stream: SCStream?) {
        DispatchQueue.main.async {
            guard self.selecting, filter.style == .display, filter.includedDisplays.count == 1,
                  let id = filter.includedDisplays.first?.displayID else { self.cancel(); return }
            self.area = CGDisplayBounds(id)
            guard self.area.width > 0, self.area.height > 0 else { self.cancel(); return }
            self.display = id
            let config = SCStreamConfiguration()
            let scale = 1280.0 / max(self.area.width, self.area.height)
            config.width = Int((self.area.width * scale).rounded())
            config.height = Int((self.area.height * scale).rounded())
            config.showsCursor = true
            config.capturesAudio = false
            config.minimumFrameInterval = CMTime(value: 1, timescale: 2)
            config.queueDepth = 3
            let capture = SCStream(filter: filter, configuration: config, delegate: self)
            do {
                try capture.addStreamOutput(self, type: .screen, sampleHandlerQueue: self.queue)
            } catch { self.cancel(); return }
            self.stream = capture
            capture.startCapture { error in
                DispatchQueue.main.async {
                    guard self.selecting else { return }
                    if error != nil { self.cancel(); return }
                    self.selecting = false
                    self.selected?(true)
                }
            }
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        DispatchQueue.main.async {
            guard self.stream === stream else { return }
            if self.selecting { self.cancel() } else { self.ended?() }
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard sample.isValid,
              let meta = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]], let raw = meta.first?[.status] as? Int,
              let status = SCFrameStatus(rawValue: raw) else { return }
        if status == .idle { return }
        guard status == .complete, let pixels = sample.imageBuffer else {
            lastImage = nil
            return
        }
        let image = CIImage(cvPixelBuffer: pixels)
        lastImage = context.createCGImage(image, from: image.extent)
        if waiting { emit() }
    }

    private func emit() {
        guard let image = lastImage else { waiting = true; return }
        waiting = false
        autoreleasepool { encodeJPEG(image) }
    }

    func frame() {
        guard let id = display, CGDisplayIsActive(id) != 0, CGDisplayBounds(id) == area else {
            ended?()
            return
        }
        queue.async { self.emit() }
    }

    func point(x: Int, y: Int) -> CGPoint? {
        guard let id = display, CGDisplayIsActive(id) != 0, CGDisplayBounds(id) == area,
              (0...1000).contains(x), (0...1000).contains(y) else { return nil }
        return CGPoint(x: area.minX + (area.width - 1) * CGFloat(x) / 1000,
                       y: area.minY + (area.height - 1) * CGFloat(y) / 1000)
    }

    func stop() {
        selecting = false
        display = nil
        stream?.stopCapture { _ in }
        stream = nil
        picker.remove(self)
        picker.isActive = false
        queue.async { self.lastImage = nil; self.waiting = false }
    }
}

// The standalone panel accepts a single click only on a stable, ordinary UI
// element. Never click itself, secure fields, system prompts or risky labels.
func permittedTarget(_ point: CGPoint) -> AXUIElement? {
    guard AXIsProcessTrusted() else { return nil }
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, 0.25)
    var candidate: AXUIElement?
    guard AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &candidate) == .success,
          let item = candidate else { return nil }
    var pid: pid_t = 0
    guard AXUIElementGetPid(item, &pid) == .success, pid != ProcessInfo.processInfo.processIdentifier,
          let app = NSRunningApplication(processIdentifier: pid), let bundle = app.bundleIdentifier,
          bundle.range(of: "SecurityAgent|systempreferences|SystemSettings|UserNotificationCenter|CoreServicesUIAgent|authorization|loginwindow|LocalAuthentication",
                       options: [.regularExpression, .caseInsensitive]) == nil else { return nil }
    AXUIElementSetMessagingTimeout(item, 0.25)
    let restricted = #"(?i)secure|password|delete|purchase|allow|grant|approve|publish|install|send|submit|支付|购买|删除|授权|同意|允许|发送|提交|密码|密钥|发布|安装|转账|确认"#
    for key in [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute] {
        var value: CFTypeRef?
        let status = AXUIElementCopyAttributeValue(item, key as CFString, &value)
        if status == .cannotComplete || status == .invalidUIElement { return nil }
        if let text = value as? String, text.range(of: restricted, options: .regularExpression) != nil { return nil }
    }
    return item
}

// For a hosted session report geometry only. DSH authorizes the app and
// dispatches the click with its own approved window handle.
func windowAt(_ point: CGPoint, _ element: AXUIElement) -> [String: String]? {
    var pid: pid_t = 0
    var windowRef: CFTypeRef?
    guard AXUIElementGetPid(element, &pid) == .success,
          AXUIElementCopyAttributeValue(element, kAXWindowAttribute as CFString, &windowRef) == .success,
          let ref = windowRef, CFGetTypeID(ref) == AXUIElementGetTypeID() else { return nil }
    let window = ref as! AXUIElement
    var position: CFTypeRef?, dimensions: CFTypeRef?
    guard AXUIElementCopyAttributeValue(window, kAXPositionAttribute as CFString, &position) == .success,
          AXUIElementCopyAttributeValue(window, kAXSizeAttribute as CFString, &dimensions) == .success,
          let pos = position, let size = dimensions, CFGetTypeID(pos) == AXValueGetTypeID(),
          CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
    var origin = CGPoint.zero, extent = CGSize.zero
    guard AXValueGetValue(pos as! AXValue, .cgPoint, &origin),
          AXValueGetValue(size as! AXValue, .cgSize, &extent),
          CGRect(origin: origin, size: extent).contains(point) else { return nil }
    return ["pid": String(pid), "left": "\(origin.x)", "top": "\(origin.y)",
            "width": "\(extent.width)", "height": "\(extent.height)",
            "px": "\(point.x)", "py": "\(point.y)"]
}
