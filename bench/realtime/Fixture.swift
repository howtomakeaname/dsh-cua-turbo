import AppKit

// Disposable window. Every click is recorded independently of model output.
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let window = NSWindow(contentRect: NSRect(x: 100, y: 100, width: 540, height: 275),
                      styleMask: [.titled, .closable], backing: .buffered, defer: false)
window.title = "SkyDive Realtime Lab"
let display = NSTextField(labelWithString: "请选择操作")
display.font = .systemFont(ofSize: 24, weight: .medium)
display.frame = NSRect(x: 28, y: 184, width: 480, height: 50)
window.contentView?.addSubview(display)
let names = ["打开目录", "查询", "下一步", "开始准备", "蓝色", "绿色", "重置"]
let record = Bundle.main.bundleURL.deletingLastPathComponent()
    .appendingPathComponent("input-\(ProcessInfo.processInfo.processIdentifier).log")
try Data().write(to: record, options: .withoutOverwriting)
let output = try FileHandle(forWritingTo: record)
func log(_ action: String) {
    let time = Int(Date().timeIntervalSince1970 * 1000)
    output.write(Data("\(time) \(action)\n".utf8))
}
final class Controller: NSObject {
    var version = 0
    var buttons = [NSButton]()
    func label(_ text: String) {
        display.stringValue = text
        log("state=" + text)
    }
    func later(_ seconds: Double, _ text: String, _ index: Int) {
        let id = version
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) {
            if self.version == id {
                self.buttons[index].isEnabled = true
                self.label(text)
            }
        }
    }
    @objc func clicked(_ button: NSButton) {
        log("input=" + button.title)
        version += 1
        switch button.title {
        case "打开目录": label("目录已打开")
        case "查询":
            buttons[2].isEnabled = false
            label("正在加载")
            later(3, "数据已就绪", 2)
        case "下一步": label("核对完成")
        case "开始准备":
            buttons[4].isEnabled = false
            label("正在准备")
            later(6, "蓝色可用", 4)
        case "蓝色": label("已选蓝色")
        case "绿色": label("已选绿色")
        default:
            buttons[2].isEnabled = false
            buttons[4].isEnabled = false
            label("请选择操作")
        }
    }
}
let controller = Controller()
for (i, name) in names.enumerated() {
    let button = NSButton(title: name, target: controller, action: #selector(Controller.clicked(_:)))
    button.font = .systemFont(ofSize: 16)
    button.frame = NSRect(x: 18 + i % 4 * 126, y: 120 - i / 4 * 62, width: 120, height: 48)
    button.isEnabled = i != 2 && i != 4
    window.contentView?.addSubview(button)
    controller.buttons.append(button)
}
window.orderFrontRegardless()
log("ready")
DispatchQueue.main.asyncAfter(deadline: .now() + 1800) { app.terminate(nil) }
app.run()
