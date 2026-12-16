// A socket belongs to a single consented session. Never reconnect or retry a
// tool after a disconnect: the desktop may already have accepted the action.
export function connectSocket({ initial, signal, onEvent, onFailure },
  { label, endpoint, headers, encode = event => event, decode = event => event }, Socket = WebSocket) {
  signal.throwIfAborted()
  const socket = new Socket(endpoint, headers ? { headers } : undefined)
  let ready = false, closing = false, frame = 0, lastImage = -Infinity
  const timer = setTimeout(() => fail(label + ' handshake timed out'), 15000)
  function close() {
    if (closing) return
    closing = true
    clearTimeout(timer)
    signal.removeEventListener('abort', close)
    if (ready && socket.readyState === 1) {
      try { socket.send(JSON.stringify(encode({ type: 'session.close' }))) } catch {}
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
    if (socket.readyState !== 1 || socket.bufferedAmount > 1024 * 1024) return fail(label + ' connection stalled')
    try { socket.send(JSON.stringify(encode(event))) } catch { fail(label + ' send failed') }
  }
  signal.addEventListener('abort', close, { once: true })
  socket.addEventListener('open', () => write(initial))
  socket.addEventListener('close', () => fail(label + ' disconnected'))
  socket.addEventListener('error', () => fail(label + ' connection failed'))
  socket.addEventListener('message', ({ data }) => {
    try {
      if (typeof data !== 'string' || data.length > 2000000) throw new Error()
      const event = decode(JSON.parse(data))
      if (!event) return
      if (typeof event.type !== 'string') throw new Error()
      if (closing) {
        if (event.type === 'session.closed') socket.close()
        return
      }
      if (event.type === 'error') {
        const code = String(event.error?.code ?? event.code ?? '')
        return fail(label + ' service error' + (/^\d{1,10}$/.test(code) ? ' ' + code : ''))
      }
      if (event.type === 'session.closed') return fail(label + ' session ended')
      if (event.type === 'session.created') {
        if (ready) throw new Error()
        ready = true
        clearTimeout(timer)
      }
      if (ready) onEvent(event)
    } catch { fail('Invalid ' + label + ' response') }
  })
  return {
    close,
    send(event) { if (ready) write(event) },
    audio(audio) {
      if (!ready || closing) return
      if (typeof audio !== 'string' || audio.length !== 856 || Buffer.from(audio, 'base64').length !== 640) {
        return fail('Invalid microphone packet')
      }
      write({ type: 'input.audio', audio })
    },
    image(image) {
      const now = performance.now()
      if (!ready || closing || socket.bufferedAmount > 65536 || now - lastImage < 500) return false
      if (typeof image !== 'string' || !image.startsWith('/9j/') || image.length > 900000) return false
      lastImage = now
      write({ type: 'input.image', image, frame: ++frame })
      return true
    },
  }
}
