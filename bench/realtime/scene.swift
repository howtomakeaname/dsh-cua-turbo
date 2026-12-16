// Render a private test scene using only the two explicitly bound windows.
// Never fall back to a display capture, including on startup or window loss.
import AppKit
import ScreenCaptureKit

enum SceneError: Error { case arguments, missingWindow, bitmap }

func window(_ pid: String, _ title: String) async throws -> SCWindow {
    guard let pid = Int32(pid), pid > 0,
          ["bookmarks", "Report", "Ledger", "Settlement", "Manifest", "Audit"].contains(title)
        else { throw SceneError.arguments }
    var prepared = false
    for _ in 0..<20 {
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
        // Chrome can ignore a chrome:// argument in a fresh profile. Prepare
        // just that process before timing, never post a system-wide shortcut.
        if title == "bookmarks", !prepared, content.windows.contains(where: {
            $0.owningApplication?.processID == pid && $0.owningApplication?.bundleIdentifier == "com.google.Chrome" &&
            $0.isOnScreen && ["New Tab", "新标签页"].contains($0.title ?? "")
        }) {
            prepared = true
            for down in [true, false] {
                let key = CGEvent(keyboardEventSource: nil, virtualKey: 11, keyDown: down)
                key?.flags = [.maskCommand, .maskAlternate]
                key?.postToPid(pid)
            }
        }
        let windows = content.windows.filter {
            guard $0.windowLayer == 0, let owner = $0.owningApplication, owner.processID == pid,
                  $0.frame.width > 400, $0.frame.height > 300, let name = $0.title else { return false }
            if title == "bookmarks" {
                return owner.bundleIdentifier == "com.google.Chrome" &&
                    (name.contains("书签") || name.localizedCaseInsensitiveContains("bookmark"))
            }
            return owner.bundleIdentifier == "org.libreoffice.script" && name.hasPrefix(title + ".odt")
        }
        if windows.count == 1 { return windows[0] }
        try await Task.sleep(nanoseconds: 180_000_000)
    }
    throw SceneError.missingWindow
}

func snapshot(_ window: SCWindow) async throws -> CGImage {
    let config = SCStreamConfiguration()
    config.width = 1280
    config.height = Int(1280 * window.frame.height / window.frame.width)
    config.showsCursor = false
    config.ignoreShadowsSingleWindow = true
    return try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: window),
                                                       configuration: config)
}

func scene(_ left: CGImage, _ right: CGImage) throws -> Data {
    guard let context = CGContext(data: nil, width: 1280, height: 720, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { throw SceneError.bitmap }
    context.interpolationQuality = .high
    context.setFillColor(gray: 0.88, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: 1280, height: 720))
    for (side, image) in [left, right].enumerated() {
        let height = CGFloat(image.height) / 2
        context.draw(image, in: CGRect(x: CGFloat(side * 640), y: (720 - height) / 2, width: 640, height: height))
    }
    guard let image = context.makeImage(),
          let jpeg = NSBitmapImageRep(cgImage: image).representation(using: .jpeg, properties: [.compressionFactor: 0.75])
        else { throw SceneError.bitmap }
    return jpeg
}

@main struct Scene {
    @MainActor static func main() async {
        // Establish the WindowServer connection on the main thread before
        // asynchronous captures start on the cooperative pool.
        NSApplication.shared.setActivationPolicy(.prohibited)
        do { try await capture() }
        catch {
            FileHandle.standardError.write(Data("Test scene unavailable (\(error))\n".utf8))
            exit(1)
        }
    }
    static func capture() async throws {
        let args = CommandLine.arguments
        guard args.count == 6, args[1] != args[3], CGPreflightScreenCaptureAccess() else { throw SceneError.arguments }
        let a = try await window(args[1], args[2])
        let b = try await window(args[3], args[4])
        let folder = URL(fileURLWithPath: args[5], isDirectory: true)
        Task.detached { _ = readLine(); exit(0) }
        var index = 0, previous: Data?
        while true {
            async let left = snapshot(a)
            async let right = snapshot(b)
            let jpeg = try await scene(left, right)
            if jpeg != previous {
                try jpeg.write(to: folder.appendingPathComponent("\(index).jpg"), options: .atomic)
                previous = jpeg
                index += 1
            }
            try await Task.sleep(nanoseconds: 440_000_000)
        }
    }
}
