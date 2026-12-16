import AppKit

let directory = URL(fileURLWithPath: CommandLine.arguments[1])
let svg = try String(contentsOfFile: "icon.svg", encoding: .utf8)
    .replacingOccurrences(of: "=\"24\"", with: "=\"1024\"")
let mark = NSImage(data: Data(svg.utf8))!
for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let pixels = size * scale
        let image = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
            bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: image)
        let side = CGFloat(pixels)
        let bounds = CGRect(x: 0, y: 0, width: side, height: side)
        NSColor.white.setFill()
        NSBezierPath(roundedRect: bounds.insetBy(dx: side * 0.09, dy: side * 0.09),
                     xRadius: side * 0.19, yRadius: side * 0.19).fill()
        mark.draw(in: bounds.insetBy(dx: side * 0.20, dy: side * 0.20))
        NSGraphicsContext.current = nil
        let suffix = scale == 1 ? "" : "@2x"
        let name = "icon_\(size)x\(size)\(suffix).png"
        try image.representation(using: .png, properties: [:])!.write(to: directory.appendingPathComponent(name))
    }
}
