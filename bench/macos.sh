#!/bin/bash
# Isolated, offline integration test. Requires macOS 14+, CLT and DeepSeek Harness.
set -euo pipefail
cd "$(dirname "$0")/.."
root="$PWD"
cli="${DSH_CLI:-/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh}"
work=$(mktemp -d "$root/.local-bench.XXXXXXXX")
export DSH_HOME="$work/home"
export FLOW_FIXTURE="$work/FlowBench.app"
trap 'if [[ -n "${pid:-}" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi; rm -rf -- "$work"' EXIT
dir="$FLOW_FIXTURE/Contents"
mkdir -p "$dir/MacOS"
fixture=bench/Fixture.swift
if [[ "${FLOW_SEED_ONLINE:-}" == 1 ]]; then
  fixture=bench/realtime/Fixture.swift
fi
swiftc "$fixture" -o "$dir/MacOS/FlowBench"
cat > "$dir/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.dsh.flow.bench</string>
<key>CFBundleName</key><string>FlowBench</string>
<key>CFBundleExecutable</key><string>FlowBench</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
codesign --force --sign - "$FLOW_FIXTURE"
"$cli" plugin --profile headless add "${FLOW_PACKAGE:-$root}"
"$cli" headless --dump-config > "$work/composed.yml"
grep 'name: dsh-skydive' "$work/composed.yml"
cat > "$work/bench.yml" <<EOF2
- id: headless-runner
  disabled: true
- id: cua-flow
  config:
    planner: {provider: flow-fixture, model: offline}
- insert:
    - id: preset-direct
      name: '@deepseek-ai/dsh-agent-preset'
      config: {id: direct, plugins: []}
    - id: computer-use
      name: '@deepseek-ai/dsh-computer-use'
    - id: cua-macos
      name: '@deepseek-ai/dsh-cua-macos'
      config: {agentPreset: direct, screenshotTarget: {longEdge: 800, maxBytes: 200000}}
    - id: flow-bench
      name: $(node -p 'JSON.stringify(process.argv[1])' "$root/bench/host.js")
EOF2
"$dir/MacOS/FlowBench" &
pid=$!
"$cli" headless --patch "$work/bench.yml" "local offline fixture"
