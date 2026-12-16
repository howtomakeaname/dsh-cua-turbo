// Timings refer to the end of the synthesized PCM clip. Driver events
// measure input requests. Count confirmations separately from tool results.
const inputs = new Set(['invoke', 'click', 'performAction', 'pressKey', 'setValue', 'paste', 'selectText', 'scroll', 'drag'])
export function trace({ events, speech, turns }) {
  const tools = events.filter(e => e.event === 'seed' && e.tools.some(t => /^computer_use_\d+$/.test(t.name)))
  const native = events.filter(e => e.event === 'native' && inputs.has(e.method))
  const receipts = events.filter(e => e.event === 'receipt')
  const offset = event => event ? event.time - speech : null
  return {
    seedCalls: tools.length,
    accepted: turns.filter(([source, name]) => ['seed', 'model'].includes(source) && name === 'computer_use').length,
    dshRequests: events.filter(e => e.event === 'request' && e.allowed).length,
    nativeRequests: native.length,
    afterSpeechMs: {
      tool: offset(tools[0]), firstInput: offset(native[0]),
      receipt: offset(events.find(e => e.event === 'ack' && e.statuses.some(s => !['rejected', 'busy'].includes(s)))),
    },
    toolErrors: receipts.filter(e => e.error).length,
  }
}
