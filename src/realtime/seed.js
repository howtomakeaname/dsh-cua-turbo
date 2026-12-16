import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const endpoint = 'wss://openspeech.bytedance.com/api/v3/realtime'

export async function apiKey(env = process.env, home = homedir()) {
  let key = env.DSH_SKYDIVE_SEED_API_KEY
  if (!key) {
    const file = await open(join(home, '.dsh', 'seed-realtime.key'),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null)
    if (!file) throw new Error('Set DSH_SKYDIVE_SEED_API_KEY or create ~/.dsh/seed-realtime.key (0600)')
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.size > 4096) {
        throw new Error('Expected an owner-only Seed API key file (chmod 600)')
      }
      key = await file.readFile('utf8')
    } finally { await file.close() }
  }
  if (!/^[!-~]{1,4096}$/.test(key.trim())) throw new Error('Invalid Seed API key format')
  return key.trim()
}

// Keep the local preference stable when a provider's speaker ID changes.
const speakers = new Map([
  ['xiaoya', ['温柔小雅', 'multi_female_wenrouxiaoya_v3_uranus_bigtts']],
  ['yunzhou', ['云舟 · 男声', 'multi_male_m191_v3_uranus_bigtts']],
  ['zhixing', ['知性女声', 'multi_female_zhixingnv_v3_uranus_bigtts']],
  ['vv', ['VV · 原声', 'zh_female_vv_jupiter_bigtts']],
])
export const voiceOptions = Array.from(speakers, ([id, [label]]) => ({ id, label }))

export function createSession(instructions, tools, voice = voiceOptions[0].id) {
  const speaker = speakers.get(voice)
  if (!speaker) throw new Error('Unknown realtime voice')
  return {
    type: 'session.create',
    session: {
      model: '1.3.0.0', instructions, tools,
      audio: {
        input: { format: { type: 'pcm', rate: 16000 } },
        output: { format: { type: 'pcm_s16le', rate: 24000 }, voice: speaker[1] },
      },
    },
    extension: { video: { frame_format: 'JPEG', frame_rate: 2 }, extra: { enable_proactive_speak: true } },
  }
}

export function toolResults(items) {
  return { type: 'conversation.item.create', items: items.map(({ id, result }) => ({
    role: 'tool', call_id: id, content: [{ type: 'input_text', text: JSON.stringify(result) }],
  })) }
}

// A socket belongs to a single consented session. Never reconnect or retry a
// tool after a disconnect: the desktop may already have accepted the action.
export function connectSeed({ key, initial, signal, onEvent, onFailure }, Socket = WebSocket) {
  signal.throwIfAborted()
  const socket = new Socket(endpoint, { headers: { 'X-Api-Key': key, 'X-Api-Connect-Id': randomUUID() } })
  let ready = false, closing = false, frame = 0, lastImage = -Infinity
  const timer = setTimeout(() => fail('Seed handshake timed out'), 15000)
  function close() {
    if (closing) return
    closing = true
    clearTimeout(timer)
    signal.removeEventListener('abort', close)
    if (ready && socket.readyState === 1) {
      try { socket.send(JSON.stringify({ type: 'session.close' })) } catch {}
      const timeout = setTimeout(() => socket.close(), 800)
      timeout.unref()
    } else socket.close()
  }
  function fail(reason) {
    if (closing) return
    close()
    onFailure(new Error(reason))
  }
  function write(event) {
    if (closing || signal.aborted) return
    if (socket.readyState !== 1 || socket.bufferedAmount > 1024 * 1024) return fail('Seed connection stalled')
    try { socket.send(JSON.stringify(event)) } catch { fail('Seed send failed') }
  }
  signal.addEventListener('abort', close, { once: true })
  socket.addEventListener('open', () => write(initial))
  socket.addEventListener('close', () => fail('Seed disconnected'))
  socket.addEventListener('error', () => fail('Seed connection failed. Check speech service, API key and network.'))
  socket.addEventListener('message', ({ data }) => {
    try {
      if (typeof data !== 'string' || data.length > 2000000) throw new Error()
      const event = JSON.parse(data)
      if (closing) {
        if (event.type === 'session.closed') socket.close()
        return
      }
      if (event.type === 'error') {
        const code = String(event.error?.code ?? event.code ?? '')
        return fail('Seed service error' + (/^\d{1,10}$/.test(code) ? ' ' + code : ''))
      }
      if (event.type === 'session.closed') return fail('Seed session ended')
      if (event.type === 'session.created') {
        if (ready) throw new Error()
        ready = true
        clearTimeout(timer)
      }
      if (ready) onEvent(event)
    } catch { fail('Invalid Seed response') }
  })
  return {
    close,
    send(event) { if (ready) write(event) },
    audio(audio) {
      if (!ready || closing) return
      if (typeof audio !== 'string' || audio.length !== 856 || Buffer.from(audio, 'base64').length !== 640) {
        return fail('Invalid microphone packet')
      }
      write({ type: 'input_audio_buffer.append', audio })
    },
    image(image) {
      const now = performance.now()
      if (!ready || closing || socket.bufferedAmount > 65536 || now - lastImage < 500) return false
      if (typeof image !== 'string' || !image.startsWith('/9j/') || image.length > 900000) return false
      lastImage = now
      write({ type: 'input_image_buffer.append', image, frame_id: 'screen_' + ++frame })
      return true
    },
  }
}
