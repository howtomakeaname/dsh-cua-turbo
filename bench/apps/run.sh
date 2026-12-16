#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
root="$PWD"
unset FLOW_OFFICE_RECORD_DIR
entry=apps
if [[ "${FLOW_COMPLEX:-0}" == 1 ]]; then
  entry=office
  export FLOW_POINTER="${FLOW_POINTER:-static}"
  if [[ "${FLOW_RECORD:-0}" == 1 ]]; then
    mkdir -p "$root/.local"
    FLOW_OFFICE_RECORD_DIR=$(mktemp -d "$root/.local/office-takes-XXXXXXXX")
    export FLOW_OFFICE_RECORD_DIR
    swiftc -parse-as-library -O "$root/bench/office/capture.swift" -o "$FLOW_OFFICE_RECORD_DIR/capture"
    echo "TAKES $FLOW_OFFICE_RECORD_DIR"
  fi
fi
if [[ "${FLOW_SCENARIOS:-0}" == 1 ]]; then
  entry=scenarios
  export FLOW_POINTER="${FLOW_POINTER:-static}"
fi
if [[ "${FLOW_CROSS_APP:-0}" == 1 ]]; then
  entry=cross-app
  export FLOW_POINTER="${FLOW_POINTER:-static}"
fi
cli="${DSH_CLI:-/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh}"
credential="${DSH_HOME:-$HOME/.dsh}/.credentials.yaml"
work=$(mktemp -d /private/tmp/desktop-apps.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
export DSH_HOME="$work/home" DSH_PERMISSION_MODE=read-only
mkdir -p "$work/empty"
if [[ "$entry" == cross-app ]]; then
  export FLOW_TEXT_LAUNCHER="$work/open-text"
  swiftc "$root/bench/cross-app/open-text.swift" -o "$FLOW_TEXT_LAUNCHER"
fi
"$cli" plugin --profile headless add "${FLOW_PACKAGE:-$root}"
cat > "$work/test.yml" <<EOF2
- id: headless-runner
  disabled: true
EOF2
if [[ "${FLOW_OFFICE_CHECKS:-0}" != 1 && "${FLOW_CLIPBOARD_CHECK:-0}" != 1 ]]; then
cat >> "$work/test.yml" <<EOF2
- id: credentials
  disabled: false
  config:
    path: $(node -p 'JSON.stringify(process.argv[1])' "$credential")
    watch: false
- id: llm-deepseek
  config:
    reasoningEffort: 'off'
EOF2
fi
cat >> "$work/test.yml" <<EOF2
- insert:
    - id: computer-use
      name: '@deepseek-ai/dsh-computer-use'
    - id: cua-macos
      name: '@deepseek-ai/dsh-cua-macos'
    - id: app-bench
      name: $(node -p 'JSON.stringify(process.argv[1])' "$root/bench/$entry/host.js")
EOF2
case "${FLOW_POINTER:-off}" in
  off) ;;
  static) cat "$root/profiles/pointer-macos.yml" >> "$work/test.yml" ;;
  animated) sed 's/blockAnimations: true/blockAnimations: false/' "$root/profiles/pointer-macos.yml" >> "$work/test.yml" ;;
  *) echo 'FLOW_POINTER must be off, static or animated' >&2; exit 2 ;;
esac
cd "$work/empty"
"$cli" headless --patch "$work/test.yml" "Isolated application benchmark"
