// A short handoff between an observation and an explicitly linked AX invocation.
// Single-use, agent-local, never reused for typing, pointer input, image reads or planning.
export class Snapshot {
  // Retain just the read size, never the contents of a large or incomplete tree.
  rememberSize({ appHandle, windowId }) {
    this.large = { appHandle, windowId, expires: performance.now() + 30000 }
  }

  needsLargeRead({ appHandle, windowId }) {
    return !!this.large && this.large.appHandle === appHandle && this.large.windowId === windowId &&
      performance.now() < this.large.expires
  }

  clear() {
    clearTimeout(this.timer)
    this.value = undefined
  }

  put(target, view) {
    this.clear()
    if (view.incomplete || view.image || view.secureFocus || view.tree.length > 64000) return
    this.value = { app: target.appHandle, window: target.windowId, view }
    this.timer = setTimeout(() => this.clear(), 500)
    this.timer.unref()
  }

  take(target, args, steps) {
    const last = this.value
    this.clear()
    if (!last || args.mode !== 'background' || !args.reuseMs || !args.frame || args.vision || args.screenOnly ||
        args.op !== 'act' || steps?.length !== 1 || !['invoke', 'find'].includes(steps[0].op) ||
        target.appHandle !== last.app || args.windowId !== last.window || target.windowId !== last.window ||
        args.frame !== last.view.frame || performance.now() - last.view.at > args.reuseMs ||
        (args.until && last.view.tree.toLowerCase().includes(args.until.toLowerCase()))) return
    return last.view
  }
}
