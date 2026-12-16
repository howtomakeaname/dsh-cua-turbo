// These checks can only suppress a reply. Model text and audio are never
// evidence of execution, nor can either be converted into a tool request.
function narratesAction(text) {
  const s = text.normalize('NFKC').replace(/[\p{P}\p{Z}\p{Cf}\s]/gu, '').toLowerCase()
  return !s || /computeruse|调用|工具|操作完成|执行完|已完成|搞定了|处理好了|搞好了|任务完成|任务成功|操作成功|执行成功|操作了|已为你|帮你|替你|为您|已将|已把|已在|已向/.test(s) ||
    /(?:我|已经|已|正在|马上|这就|成功|刚刚|刚才).{0,16}(?:点击|点开|打开|执行|操作|启动|输入|写入|填|选中|查找|搜索|检索|保存|复制|粘贴|切换|发出|发送|提交|修改|更新|运行|关闭)/.test(s) ||
    /(?:打开|点击|输入|填入|启动|切换|写入|保存|执行|发送|提交|修改)(?:了|完毕|成功|完成|好了)/.test(s) ||
    /toolcall|calledthe|usedthetool|ialready|ijust|iwill|ill(?:open|click|type)|i(?:ve)?(?:opened|clicked|used|called|ran|typed|saved|sent|executed)|^done|completed|successfully/.test(s)
}

// Keep preambles out of the speaker until the complete text and final ASR
// are both available. Once cleared, stream subsequent PCM without waiting
// for TTS to finish. Bound queued PCM below the native player's 12s limit.
export function desktopReply(notify) {
  let text = '', bytes = 0, buffered = [], checked = false, complete = false, blocked = false
  function discard() {
    blocked = true
    buffered = []
  }
  function check(finalSpeech) {
    if (!complete || !finalSpeech || blocked || checked) return
    if (narratesAction(text)) return discard()
    checked = true
    notify({ answer: text.slice(-400) })
    for (const play of buffered) notify({ play })
    buffered = []
  }
  return {
    delta(part) {
      if (complete || blocked || typeof part !== 'string' || text.length + part.length > 8192) return discard()
      text += part
    },
    audio(play) {
      if (blocked || !play) return
      if (checked) return notify({ play })
      bytes += play.length
      if (bytes > 704000 || buffered.length >= 1024) return discard()
      buffered.push(play)
    },
    finish(finalSpeech, full) {
      if (!complete && typeof full === 'string' && full) {
        if (full.length > 8192 || (text && text !== full)) return discard()
        text = full
      }
      complete = true
      check(finalSpeech)
    },
    check,
    get released() { return checked },
  }
}
