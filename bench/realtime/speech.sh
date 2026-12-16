#!/bin/bash
# Synthesize only test utterances. Never record the machine's input device.
set -euo pipefail
cd "$(dirname "$0")/../.."
dir="$PWD/.local/seed-realtime-lab/audio"
mkdir -p "$dir"
make_utterance() {
  say -v Tingting -r 225 -o "$dir/$1.aiff" "$2"
  ffmpeg -loglevel error -y -i "$dir/$1.aiff" -ac 1 -ar 16000 -af 'areverse,silenceremove=start_periods=1:start_threshold=-44dB,areverse' -f s16le "$dir/$1.pcm"
  test -s "$dir/$1.pcm" || { echo "Speech synthesis failed for $1" >&2; exit 1; }
}
make_utterance early '现在点击打开目录，然后请帮我看看这个窗口下方还有哪些颜色的按钮，等你看清楚了就简单告诉我，不要点击颜色按钮。'
make_utterance silent '点击查询，等屏幕出现数据已就绪之后，自动点击下一步，看到核对完成就停。'
make_utterance blue '先点开始准备，等蓝色可用后再点蓝色。'
make_utterance correct '改一下，不要点蓝色了，直接点绿色。'
