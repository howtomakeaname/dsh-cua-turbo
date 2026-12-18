// Standalone so the program transport can perform selection in a single host crossing.
// This function has no captures. Only validated JSON data crosses into the program.
export async function connect(request, call) {
  const { op, app, windowId, query } = request
  let caps
  try {
    caps = await call('getCapabilities', {})
  } catch {
    throw new Error('CUA_CAPABILITY_CHECK_FAILED')
  }
  if (caps?.sessionLocked !== false) throw new Error('An unlocked desktop is required')
  if (caps.permissions?.accessibility === false) throw new Error('CUA_CAPABILITY_CHECK_FAILED')
  if (op === 'status') return { caps }
  const windowsProvider = caps.platform === 'windows'
  if (op === 'apps') {
    if (!query) return { apps: await call('listApps', {}) }
    if (!windowsProvider || caps.methods?.includes('findApps')) return { apps: await call('findApps', { query }) }
    const apps = await call('listApps', {})
    return { apps: apps.filter(item => [item.id, item.name, item.displayName].some(value =>
      value?.toLowerCase().includes(query.toLowerCase()))) }
  }
  if (windowsProvider && /^\d+$/.test(app)) {
    throw new Error('Windows requires the exact app id from op=apps or an absolute .exe path, not a PID or HWND.')
  }
  let appHandle = request.retained
  if (appHandle == null) {
    try {
      appHandle = (await call('getApp', { selector: app })).appHandle
    } catch (error) {
      // A document title cannot disambiguate two processes of the same app.
      // Do not enumerate other applications or switch targets on a failure.
      if (!/^\d+$/.test(app) && /\b(?:APP_UNAVAILABLE|AMBIGUOUS_APP)\b/.test(error?.message)) {
        if (windowsProvider) throw new Error(error.message +
          ' On Windows use the exact id returned by op=apps or an absolute .exe path. Do not guess a display name.')
        throw new Error(error.message + ' If the user supplied a process ID, pass that exact PID as the app string. ' +
          'Use observe without windowId to read a sole visible window. Do not guess app names or use a document title.')
      }
      throw error
    }
  }
  if (!appHandle) throw new Error('Application access unavailable')
  let selected = windowId
  if (!selected || op === 'windows') {
    const windows = await call('listWindows', { appHandle })
    const visible = windows.filter(w => w.isOnScreen)
    if (op === 'windows' || visible.length !== 1) return { appHandle, windows }
    selected = visible[0].windowId
  }
  const target = { appHandle, windowId: selected, caps }
  if (request.read) {
    const start = performance.now()
    // Match after selection. A hint must never choose a window or skip listing.
    target.expanded = !!request.expand && request.expand.windowId === selected
    const read = target.expanded ? { ...request.read, ...request.expand.limits } : request.read
    target.retries = target.retryMs = 0
    for (let attempt = 0; ; attempt++) {
      try {
        target.first = await call('getState', { appHandle, windowId: selected, ...read })
        break
      } catch (error) {
        if (attempt >= 2 || !/NATIVE_ERROR|AXError|Accessibility read .*failed|AXFocusedWindow|error -2520\d|WINDOW_CHANGED: The window changed during AX observation\b/i.test(error?.message ?? '')) throw error
        const waiting = performance.now()
        await new Promise(resolve => setTimeout(resolve, 80 * (attempt + 1)))
        target.retries++
        target.retryMs += performance.now() - waiting
      }
    }
    target.readMs = performance.now() - start
  }
  return target
}
