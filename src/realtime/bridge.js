import { connectSocket } from './socket.js'

// A separately managed local process owns its upstream protocol and secrets.
// Require an explicit loopback port. Never resolve hostnames or put credentials
// in the URL, the handshake, or the model's instructions.
export function bridgeProvider({ endpoint, model }) {
  const match = typeof endpoint === 'string' && /^ws:\/\/127\.0\.0\.1:([1-9]\d{3,4})(?:\/[\w/-]*)?$/.exec(endpoint)
  if (!match || +match[1] < 1024 || +match[1] > 65535) {
    throw new Error('Expected ws://127.0.0.1:<port>/path for the local realtime bridge')
  }
  return {
    id: 'bridge', label: '本机语音桥接服务', voices: [],
    connect({ initial, onEvent, onFailure, signal }, Socket) {
      const message = {
        type: 'session.create', version: 1,
        session: { instructions: initial.session.instructions, tools: initial.session.tools, model },
        media: { encoding: 'pcm_s16le', channels: 1, inputHz: 16000, outputHz: 24000,
          packetMs: 20, image: 'jpeg', maxFps: 2 },
      }
      return connectSocket({ initial: message, signal, onEvent, onFailure },
        { label: 'Local bridge', endpoint }, Socket)
    },
  }
}
