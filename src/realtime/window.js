import { treeLimits, summarize } from '../surface.js'
import { connect } from '../connection.js'
import { run } from '../run.js'

// Both the standard host and Desktop's program binding go through DSH's app
// authorization. Never fall back to a display capture or follow frontmost focus.
export function windowDriver(base, readAttachment) {
  let selected
  async function call(method, params, signal) {
    signal.throwIfAborted()
    const value = await base.call(method, params, signal)
    signal.throwIfAborted()
    if (method === 'getState') {
      if (value.appHandle !== selected?.appHandle || value.windowId !== selected.windowId ||
          value.windows?.some(w => w.windowId === selected.windowId && w.isOnScreen === false) ||
          !value.snapshotId || summarize(value).secureFocus) throw new Error('Protected or changed window')
    }
    return value
  }
  const driver = {
    call, guard: {}, approve: (detail, signal) => base.approve(detail, signal),
    async connect(args, signal, stats) {
      if (!selected || selected.app !== args.app || selected.windowId !== args.windowId) throw new Error('Wrong window')
      return connect({ ...args, retained: selected.appHandle }, (method, params) => {
        stats.calls++
        return call(method, params, signal)
      })
    },
    async selectWindow({ app, windowId }, signal, stats) {
      const target = await connect({ op: 'windows', app, windowId }, (method, params) => {
        stats.calls++
        return call(method, params, signal)
      })
      const visible = target.windows.filter(w => w.windowId === windowId && w.isOnScreen)
      if (visible.length !== 1) throw new Error('Select a visible window belonging to this app')
      selected = { app, windowId, appHandle: target.appHandle }
      await call('getState', { appHandle: selected.appHandle, windowId, ...treeLimits }, signal)
      return visible[0]
    },
    async capture(target, signal) {
      const { appHandle, windowId } = await driver.connect(target, signal, { calls: 0 })
      await call('getState', { appHandle, windowId, ...treeLimits }, signal)
      const image = await call('screenshot', { appHandle, windowId }, signal)
      if ((image.windowId !== undefined && image.windowId !== windowId) ||
          (image.appHandle !== undefined && image.appHandle !== appHandle)) throw new Error('Wrong screenshot target')
      if (image.data && typeof image.data === 'string') return { data: Buffer.from(image.data, 'base64') }
      return readAttachment(image.attachment, signal)
    },
    execute(args, signal, stats) {
      return run(args, driver, signal, stats)
    },
  }
  return driver
}
