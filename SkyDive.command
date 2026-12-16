#!/bin/bash
set -eu
cd "$(dirname "$0")"
runtime="$HOME/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node"
if [[ ! -x "$runtime" ]]; then
  runtime="$(command -v node || true)"
fi
if [[ -z "$runtime" ]]; then
  echo "需要 DeepSeek Harness 或 Node.js 22 以上版本。"
  exit 1
fi
exec "$runtime" src/realtime/standalone.js
