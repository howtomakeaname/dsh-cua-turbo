import { chooseWindow } from './receipt.js'
import { setTimeout as delay } from 'node:timers/promises'
import { createHash } from 'node:crypto'

class LookupError extends Error {}

function requireState(value, reason) {
  if (!value) throw new LookupError(reason)
  return value
}

function decode(value) {
  // Some unrelated AX labels contain raw control characters or non-JSON escapes.
  if (value) {
    try { return JSON.parse(value) } catch { return }
  }
}

function quoted(row) {
  const value = /"(?:[^"\\]|\\.)*"/u.exec(row)?.[0]
  return decode(value)
}

function documentURL(row) {
  const value = / url=("(?:[^"\\]|\\.)*")/u.exec(row)?.[1]
  if (!value) return
  const url = URL.parse(decode(value))
  if (!url) return
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return
  return url
}

function page(rows) {
  const web = rows.find(row => /^\s*-\s*\[[\w.:-]+\] AXWebArea\b/u.test(row))
  return { url: web && documentURL(web), title: web && quoted(web) }
}

// Resolve the number and the label from the same table-of-contents entry.
// Plain prefix matching would confuse section 4 with 4.2 or 40.
export function browserValue(tree, { kind, key }) {
  const rows = tree.split('\n')
  const { url, title } = page(rows)
  if (!url) return
  if (kind === 'page') return title && { text: title }
  url.hash = ''
  const links = []
  for (const row of rows) {
    const id = /^\s*-\s*\[([\w.:-]+)\] AXLink\b/u.exec(row)?.[1]
    if (!id) continue
    const dest = documentURL(row)
    const hash = dest?.hash
    if (dest) dest.hash = ''
    links.push({ id, hash, label: quoted(row), internal: !!hash && dest.href === url.href && !/\bdisabled\b/.test(row) })
  }
  const hits = []
  for (const [i, link] of links.entries()) {
    if (!link.internal || !link.label) continue
    const combined = /^(\d+(?:\.\d+)*)(?:[.)、])?\s+(.+)$/u.exec(link.label)
    if (combined?.[1] === key) {
      hits.push({ text: combined[2], id: link.id, href: url.href + link.hash })
    } else if (link.label === key && link.hash === '#section-' + key) {
      const next = links[i + 1]
      if (next?.internal && next.label && !/^\d/.test(next.label) && !next.hash.startsWith('#section-')) {
        hits.push({ text: next.label, id: next.id, href: url.href + next.hash })
      }
    }
  }
  return hits.length === 1 ? hits[0] : undefined
}

function searchButton(tree) {
  const buttons = []
  for (const row of tree.split('\n')) {
    const id = /^\s*-\s*\[([\w.:-]+)\] AXButton\b/u.exec(row)?.[1]
    if (!id || /\bdisabled\b/.test(row)) continue
    const label = quoted(row)?.normalize('NFKC').replace(/\s+/gu, '')
    if (/^(?:全局搜索|搜索|Search)\(⌘\+?K\)$/iu.test(label)) buttons.push(id)
  }
  return buttons.length === 1 ? buttons[0] : undefined
}

// Some search suggestions append a grey prompt to AXValue after results
// arrive. Exclude only the separate, non-editable hint when the editable
// text independently agrees with the exact prefix. Never strip user text.
function searchValue(rows, row, raw) {
  const hint = /^([^\u200b\n]*)\u200b\n\n回车查看答案$/u.exec(raw)
  if (!hint) return raw.replace(/\u200b\n?$/u, '')
  const children = []
  for (const child of rows.slice(rows.indexOf(row) + 1)) {
    if (child.search(/\S/) <= row.search(/\S/)) break
    if (/\] AXStaticText\b/u.test(child)) children.push(child)
  }
  if (children.length === 3 && children[0].includes('selectionWritable=true') &&
      quoted(children[0]) === hint[1] && quoted(children[1]) === '\u200b' &&
      !children[2].includes('selectionWritable=true') && quoted(children[2]) === '回车查看答案') return hint[1]
}

// A chat composer is also a writable AXTextArea. Require the application's
// search dialog, its search web area and a single focused editor together.
export function searchEditor(state) {
  if (state.windowId !== state.focusedWindowId) return
  const rows = state.tree.split('\n')
  const window = rows.find(r => /^\s*-\s*\[[\w.:-]+\] AXWindow subrole=AXDialog\b/u.test(r))
  const web = rows.find(r => /^\s*-\s*\[[\w.:-]+\] AXWebArea\b/u.test(r))
  if (!window || !web || !/search/iu.test(quoted(window)) ||
      !/^search[-_ ]command[-_ ]bar$/iu.test(quoted(web))) return
  const fields = rows.filter(row => /\] AX(?:TextField|TextArea|SecureTextField) focused\b/u.test(row))
  if (fields.length !== 1 || /\bdisabled\b/.test(fields[0])) return
  const field = /\[([\w.:-]+)\] AXText(?:Area|Field) focused\b[^"]*\bvalueWritable=true\b[^"]*(?: = | value=)("(?:[^"\\]|\\.)*")(.*)$/u.exec(fields[0])
  if (!field) return
  // Electron terminates each paragraph with a zero-width character and
  // a line break. Never trim spaces or merge multiple paragraphs.
  const raw = decode(field[2])
  if (raw === undefined) return
  const value = searchValue(rows, fields[0], raw)
  if (value === undefined || value.length > 256 || /[\p{Cc}\p{Cf}]/u.test(value)) return
  const range = /\bselection=\[(\d+),(\d+)\]/u.exec(field[3])
  const selected = / selectedText=("(?:[^"\\]|\\.)*")/u.exec(field[3])
  const full = !!range && +range[1] === 0 && +range[2] === value.length &&
    !!selected && decode(selected[1]) === value
  return { id: field[1], value, full, atEnd: !!range && +range[1] === value.length && +range[2] === 0 }
}

const digest = text => createHash('sha256').update(text).digest('hex')
const visible = w => w.isOnScreen && w.onCurrentSpace !== false

// A local state machine owns all I/O. Never retry an input or hand the
// request to a second executor once this path has accepted it.
export async function transfer(plan, invoke, signal, { receipt, ask, previous = {}, progress = () => {}, capabilities }) {
  const call = async (method, params) => {
    signal.throwIfAborted()
    const result = await invoke(method, params, signal)
    signal.throwIfAborted()
    return result
  }
  async function bind({ selector, bundle, window }) {
    const app = await call('getApp', { selector })
    requireState(app.bundleId === bundle && app.appHandle, '应用与请求不符')
    const refresh = () => call('listWindows', { appHandle: app.appHandle })
    const windows = await refresh()
    // An explicitly selected background window can expose a live AX tree
    // even when macOS reports no on-screen bounds. Never infer a hidden ID.
    const candidates = windows.filter(w => window ? w.windowId === window && w.onCurrentSpace !== false :
      visible(w) && w.title?.trim())
    const windowId = candidates.length === 1 ? candidates[0].windowId :
      !window && ask && await chooseWindow(candidates, ask, refresh, signal)
    requireState(windowId, '需要一个明确的应用窗口')
    return { appHandle: app.appHandle, windowId }
  }
  async function read(target, maxElements) {
    const state = await call('getState', { ...target, maxElements, maxDepth: 40 })
    requireState(state.appHandle === target.appHandle && state.windowId === target.windowId &&
      state.snapshotId && state.tree && !/AXSecureTextField focused/.test(state.tree), '无法核对窗口')
    receipt({ status: 'observed', metrics: { reads: 1 } })
    return state
  }
  async function input(method, params) {
    const result = await call(method, params)
    requireState(result?.dispatched === true, '没有输入回执')
    receipt({ status: 'dispatched', metrics: { dispatched: 1 } })
  }
  function press(state, elementId) {
    return input('invoke', { appHandle: state.appHandle, windowId: state.windowId, snapshotId: state.snapshotId, elementId })
  }
  async function editor(main) {
    let state = await read(main, 100)
    if (!state.focusedWindowId || state.focusedWindowId === main.windowId) {
      state = await read(main, 2200)
      requireState(!state.focusedWindowId || state.focusedWindowId === main.windowId, '焦点已经变化')
      await press(state, requireState(searchButton(state.tree), '没有找到唯一的全局搜索入口'))
      for (const wait of [40, 90, 180, 320]) {
        await delay(wait, undefined, { signal })
        state = await read(main, 100)
        if (state.focusedWindowId && state.focusedWindowId !== main.windowId) break
      }
    }
    const dialog = { ...main, windowId: state.focusedWindowId }
    requireState(dialog.windowId && dialog.windowId !== main.windowId, '未定位到搜索弹层')
    for (const wait of [0, 85, 160]) {
      if (wait) await delay(wait, undefined, { signal })
      state = await read(dialog, 96)
      const field = searchEditor(state)
      if (field) return { dialog, field }
    }
    throw new LookupError('无法确认搜索框')
  }

  try {
    const caps = capabilities ?? await call('getCapabilities', {})
    requireState(caps.sessionLocked === false, '桌面已锁定')
    let text = plan.key
    if (plan.source) {
      progress('正在读取网页标题')
      const browser = await bind(plan.source)
      let state = await read(browser, plan.kind === 'page' ? 150 : 1300)
      let hit = browserValue(state.tree, plan)
      if (!hit && state.truncated) {
        state = await read(browser, 4000)
        hit = browserValue(state.tree, plan)
      }
      text = requireState(hit?.text, '未找到唯一的目录标题')
      if (plan.navigate) {
        await press(state, hit.id)
        for (const wait of [0, 90, 240]) {
          if (wait) await delay(wait, undefined, { signal })
          const next = await read(browser, 150)
          if (page(next.tree.split('\n')).url?.href === hit.href) break
          if (wait === 240) throw new LookupError('未核对到指定章节的页面地址')
        }
      }
    }
    const value = plan.prefix + text + plan.suffix
    requireState(value.trim() && value.length <= 256 && !/[\p{Cc}\p{Cf}]/u.test(value), '检索词格式异常')
    progress('正在核对全局搜索框')
    const { dialog, field } = await editor(await bind(plan.dest))
    const current = field.value
    const owned = previous.app === dialog.appHandle && previous.window === dialog.windowId && previous.hash === digest(current)
    if (current !== value) {
      requireState(!current || owned || plan.replace, '已保留搜索框中的其他内容')
      requireState(caps.keyboard?.some(scope => scope === 'window' || scope === 'app'), '无法定向输入')
      const dest = caps.keyboard.includes('window') ? dialog : { appHandle: dialog.appHandle }
      async function verify(expected, check, reason) {
        for (const wait of [0, 70, 135, 240]) {
          if (wait) await delay(wait, undefined, { signal })
          const next = searchEditor(await read(dialog, 96))
          requireState(next && next.id === field.id, '搜索框焦点已变化')
          if (next.value === expected && check(next)) return
          // typeText can publish intermediate prefixes while it is still
          // delivering characters. The remaining work is read-only here.
          if (expected === current) requireState(next.value === current, reason)
        }
        throw new LookupError(reason)
      }
      // AXPress can just focus Clear. AXValue can append a paragraph.
      // Select a single line and require the exact text AND range before
      // typing. A failed selection leaves the old query intact.
      if (current && !field.full) {
        if (!field.atEnd) {
          await input('pressKey', { ...dest, key: 'right', modifiers: ['command'] })
          await verify(current, f => f.atEnd, '未定位到查询词末尾')
        }
        await input('pressKey', { ...dest, key: 'left', modifiers: ['command', 'shift'] })
        await verify(current, f => f.full, '未能选中完整查询词')
      }
      await input('typeText', { ...dest, text: value })
      await verify(value, () => true, '搜索框内容不一致')
    }
    // A rich editor may temporarily echo a value before rendering its own
    // stored text. A match must survive a fresh snapshot after the edit.
    await delay(95, undefined, { signal })
    const settled = searchEditor(await read(dialog, 96))
    requireState(settled?.id === field.id && settled.value === value, '搜索框内容已变化')
    if (current !== value) Object.assign(previous, { app: dialog.appHandle, window: dialog.windowId, hash: digest(value) })
    return { verified: true, answer: '已核对飞书全局搜索框的完整内容。' }
  } catch (error) {
    signal.throwIfAborted()
    return { verified: false, answer: error instanceof LookupError ? error.message : '无法确认操作结果，请检查窗口。' }
  }
}
