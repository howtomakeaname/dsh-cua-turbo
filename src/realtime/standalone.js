// Local user entry point. DSH tools never pass the standalone capability.
import { realtimeSession } from './session.js'
import { metrics } from '../run.js'

const stop = new AbortController()
process.once('SIGINT', () => stop.abort())
process.once('SIGTERM', () => stop.abort())
console.log('请在 SkyDive 面板选择权限，点开始后选择要共享的显示器。按 Esc 或结束可断开连接。')
try {
  const result = await realtimeSession({ op: 'realtime', app: 'SkyDive', windowId: 'screen' },
    null, stop.signal, metrics(), { standalone: true })
  console.log('会话已结束。已发送画面 ' + result.images + ' 帧，已派发点击 ' + result.metrics.dispatched + ' 次。')
} catch (error) {
  if (!stop.signal.aborted) {
    console.error('实时会话已停止。' + error.message)
    process.exitCode = 1
  }
}
