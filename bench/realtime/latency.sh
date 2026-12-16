#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
root="$PWD"
cli='/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
bash bench/realtime/build.sh
audio="$root/.local/seed-realtime-lab/audio"
mkdir -p "$audio"
say -v Tingting -r 220 -o "$audio/tap.aiff" '帮我按一下屏幕里的打开目录。'
ffmpeg -loglevel error -y -i "$audio/tap.aiff" -ac 1 -ar 16000 -f s16le "$audio/tap.pcm"
work=$(mktemp -d /private/tmp/skydive-voice.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
export DSH_HOME="$work/home" DSH_PERMISSION_MODE=read-only
mkdir -p "$work/workspace"
cat > "$work/rt.yml" <<EOF
- id: headless-runner
  disabled: true
- id: credentials
  disabled: false
  config:
    path: "$HOME/.dsh/.credentials.yaml"
    watch: false
- id: llm-deepseek
  config:
    reasoningEffort: 'off'
- insert:
    - id: computer-use
      name: '@deepseek-ai/dsh-computer-use'
    - id: cua-macos
      name: '@deepseek-ai/dsh-cua-macos'
    - id: cua-flow
      name: "$root/src/plugin.js"
    - id: rt-probe
      name: "$root/bench/realtime/latency.js"
EOF
cd "$work/workspace"
"$cli" headless --patch "$work/rt.yml" "input latency"
