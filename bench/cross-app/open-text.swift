import AppKit

// Return only a new process, never the user's existing document session.
let path = URL(fileURLWithPath: CommandLine.arguments[1]).standardizedFileURL
let app = URL(fileURLWithPath: "/System/Applications/TextEdit.app")
let options = NSWorkspace.OpenConfiguration()
options.createsNewApplicationInstance = true
options.activates = false
options.arguments = ["-ApplePersistenceIgnoreState", "YES"]
let previous = Set(NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.TextEdit").map(\.processIdentifier))
NSWorkspace.shared.open([path], withApplicationAt: app, configuration: options) { instance, error in
    guard error == nil, let instance, instance.bundleIdentifier == "com.apple.TextEdit",
          !previous.contains(instance.processIdentifier) else { exit(1) }
    print(instance.processIdentifier)
    exit(0)
}
RunLoop.main.run()
