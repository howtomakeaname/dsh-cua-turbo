import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { connectSocket } from './socket.js'

const defaultModel = '1.3.0.0'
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

export function createSession(instructions, tools, voice = voiceOptions[0].id, model = defaultModel) {
  const speaker = speakers.get(voice)
  if (!speaker) throw new Error('Unknown realtime voice')
  return {
    type: 'session.create',
    session: {
      model, instructions, tools,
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

// This adapter alone knows the wire dialect, speaker IDs and model revision.
const events = new Map([
  ['conversation.item.input_audio_transcription.started', 'speech.started'],
  ['conversation.item.input_audio_transcription.delta', 'speech.delta'],
  ['conversation.item.input_audio_transcription.completed', 'speech.completed'],
  ['conversation.item.input_audio_transcription.failed', 'speech.failed'],
  ['input_audio_buffer.committed', 'speech.committed'],
  ['response.output_text.delta', 'response.text.delta'],
  ['response.output_text.done', 'response.text.done'],
  ['response.output_audio.delta', 'response.audio.delta'],
  ['response.function_call_arguments.done', 'tools.call'],
])
function decode(event) {
  const type = events.get(event.type)
  if (!type) {
    if (['session.created', 'session.updated', 'session.closed', 'error',
      'response.created', 'response.canceled', 'response.done'].includes(event.type)) return event
    return
  }
  if (type === 'tools.call') {
    const items = Array.isArray(event.items) ? event.items : [event.items]
    return { type, items: items.map(item => {
      const { name, arguments: args } = item.function ?? item
      return { call_id: item.call_id, name, arguments: args }
    }) }
  }
  return { ...event, type }
}

export function connectSeed({ key, model = defaultModel, ...session }, Socket) {
  const { instructions, tools, voice } = session.initial.session
  const initial = createSession(instructions, tools, voice, model)
  return connectSocket({ ...session, initial }, {
    label: 'Seed', endpoint, headers: { 'X-Api-Key': key, 'X-Api-Connect-Id': randomUUID() },
    decode,
    encode(event) {
      switch (event.type) {
        case 'input.audio': return { type: 'input_audio_buffer.append', audio: event.audio }
        case 'input.image': return { type: 'input_image_buffer.append', image: event.image, frame_id: 'screen_' + event.frame }
        case 'session.update': return { ...event, session: { ...event.session, model } }
        case 'tools.result': return toolResults(event.items)
        default: return event
      }
    },
  }, Socket)
}

export function seedProvider({ model } = {}) {
  return {
    id: 'seed', label: 'SeedRealtime', voices: voiceOptions, lookup: apiKey,
    connect: (options, Socket) => connectSeed({ ...options, model }, Socket),
  }
}
