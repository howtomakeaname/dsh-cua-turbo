#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
dir="$PWD/.local/seed-realtime-lab/RealtimeBench.app/Contents"
mkdir -p "$dir/MacOS"
swiftc bench/realtime/Fixture.swift -o "$dir/MacOS/RealtimeBench"
cat > "$dir/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.dsh.realtime.bench</string>
<key>CFBundleName</key><string>RealtimeBench</string>
<key>CFBundleExecutable</key><string>RealtimeBench</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
codesign --force --sign - "$dir/.."
