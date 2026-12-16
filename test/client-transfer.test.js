import test from 'node:test'
import assert from 'node:assert/strict'
import { browserValue, searchEditor, transfer } from '../src/client/transfer.js'
import { evidence, outcome } from '../src/client/receipt.js'

const root = 'https://example.org/docs'
const web = hash => '- [1] AXWebArea "Reference" url="' + root + hash + '"'
const entry = (key, text, anchor) => [
  '- [2] AXLink "' + key + '" url="' + root + '#section-' + key + '"',
  '- [3] AXStaticText = "."',
  '- [4] AXLink "' + text + '" url="' + root + '#' + anchor + '"',
].join('\n')
const doc = [web('#start'), entry('4.2', 'Child', 'sub'), entry('4', 'Blue River', 'parent')].join('\n')
const goal = {
  kind: 'section', key: '4', prefix: '', suffix: '', navigate: false,
  source: { selector: 'Chrome', bundle: 'com.google.Chrome' },
  dest: { selector: 'Lark', bundle: 'com.electron.lark' },
}
const editor = (value = '', selected = false, atStart = false) => [
  '- [0] AXWindow subrole=AXDialog "ModalWebViewWidget - search"',
  '- [2] AXWebArea expanded=false "search-command-bar"',
  '  - [9] AXGroup expanded=false',
  '    - [10] AXTextArea focused valueWritable=true = ' + JSON.stringify(value) +
    (selected ? ' selection=[0,' + value.length + '] selectedText=' + JSON.stringify(value)
      : ' selection=[' + (atStart ? 0 : value.length) + ',0]'),
  '      - [11] AXGroup expanded=false',
  '  - [14] AXButton expanded=false "清除"',
].join('\n')

test('numbered entries never select a subsection, duplicate, external link or untrusted URL', () => {
  assert.deepEqual(browserValue(doc, goal), { text: 'Blue River', id: '4', href: root + '#parent' })
  assert.equal(browserValue(doc, { kind: 'page' }).text, 'Reference')
  assert.equal(browserValue(doc, { ...goal, key: '4.2' }).text, 'Child')
  for (const tree of [doc + '\n' + entry('4', 'Duplicate', 'alt'),
    doc.replace(root + '#parent', 'https://other.example/#parent'),
    doc.replace(root + '#parent', 'javascript:alert(1)'), doc.replace('section-4"', 'section-41"')]) {
    assert.equal(browserValue(tree, goal), undefined)
  }
})

test('the focused editor must belong to the search dialog, not a chat composer', () => {
  const state = { windowId: 'B', focusedWindowId: 'B', tree: editor('\u200b\n\n"Blue"\u200b\n') }
  assert.equal(searchEditor(state), undefined)
  assert.equal(searchEditor({ ...state, tree: editor('"Blue"\u200b\n') }).value, '"Blue"')
  assert.equal(searchEditor({ ...state, tree: editor(' Test \u200b\n') }).value, ' Test ')
  assert.equal(searchEditor({ ...state, tree: editor('').replace(' = ""', ' value=""') }).value, '')
  state.tree = editor('Blue')
  assert.equal(searchEditor({ ...state, focusedWindowId: 'A' }), undefined)
  for (const tree of [state.tree.replace('search-command-bar', 'chat'), state.tree.replace('AXDialog', 'AXWindow'),
    state.tree.replace('valueWritable=true', 'valueWritable=false'), state.tree + '\n- [11] AXTextArea focused']) {
    assert.equal(searchEditor({ ...state, tree }), undefined)
  }
})

function desktop() {
  const f = { inputs: [], opened: true, value: '', hash: '#start', previous: {}, stop: new AbortController() }
  let n = 0
  async function call(method, p) {
    if (method === 'getCapabilities') return { sessionLocked: false, keyboard: f.keyboard ?? ['window'] }
    if (method === 'getApp') return { appHandle: p.selector, bundleId: p.selector === 'Chrome' ? goal.source.bundle : goal.dest.bundle }
    if (method === 'listWindows') {
      const windows = [{ windowId: 'A', title: 'App', isOnScreen: true }]
      if (p.appHandle === 'Chrome' && f.ambiguous) windows.push({ windowId: 'C', title: 'Other', isOnScreen: true })
      return windows
    }
    if (method === 'getState') return { ...p, snapshotId: String(++n), focusedWindowId: p.appHandle === 'Lark' && f.opened ? 'B' : 'A',
      tree: p.appHandle === 'Chrome' ? doc.replace('#start', f.hash)
        : p.windowId === 'A' ? '- [8] AXButton "odd\\q"\n- [9] AXButton "搜索（⌘＋K）"' : editor(f.typed && ++f.frames > 1 && f.revert ? 'Old' : f.partial && f.frames === 1 ? f.value.slice(0, 2) : f.value,
          f.selected, f.atStart).replace('Area focused', f.blur ? 'Area' : 'Area focused') }
    if (method === 'invoke') assert.equal(p.snapshotId, String(n))
    f.inputs.push(method)
    if (p.appHandle === 'Chrome') f.hash = f.wrongChapter ? '#sub' : '#parent'
    else if (method === 'invoke') f.opened = true
    else {
      assert.equal(p.windowId, f.keyboard?.includes('app') ? undefined : 'B')
      assert.equal(p.appHandle, 'Lark')
      if (method === 'pressKey') {
        if (p.key === 'right') f.atStart = false
        else {
          assert.deepEqual(p.modifiers, ['command', 'shift'])
          f.selected = !f.stale
          if (f.loseFocus) f.blur = true
        }
      } else {
        assert.equal(method, 'typeText')
        assert.ok(!f.value || f.selected)
        f.value = f.wrongText ? JSON.stringify(p.text) : p.text
        f.selected = false
        f.typed = true
        f.frames = 0
      }
    }
    if (f.interrupt) f.stop.abort()
    return { dispatched: true }
  }
  f.go = async (options = {}) => {
    const e = evidence()
    const result = await transfer({ ...goal, ...options }, call, f.stop.signal, { receipt: e.add, previous: f.previous, ask: f.ask })
    return { ...result, ...e.summary }
  }
  return f
}

test('a single plan can verify navigation, open search, fill and verify the exact field', async () => {
  const f = desktop()
  f.opened = false
  const result = await f.go({ navigate: true, prefix: 'Tag-' })
  assert.equal(result.verified, true)
  assert.equal(f.value, 'Tag-Blue River')
  assert.deepEqual(f.inputs, ['invoke', 'invoke', 'typeText'])
  assert.equal(outcome({ ...result, status: 'matched' }), 'matched')
  assert.equal((await f.go({ prefix: 'Tag-' })).inputs, 0)
  assert.equal((await f.go()).verified, true)
  assert.equal(f.value, 'Blue River')
})

test('mismatch, existing text, changed page or takeover stops the entire transfer', async () => {
  for (const [settings, count] of [[{ wrongText: true }, 1], [{ revert: true }, 1], [{ value: 'user' }, 0], [{ wrongChapter: true }, 1]]) {
    const f = Object.assign(desktop(), settings)
    const result = await f.go({ navigate: !!settings.wrongChapter })
    assert.equal(result.verified, false)
    assert.equal(f.inputs.length, count)
  }
  const f = desktop()
  f.interrupt = true
  await assert.rejects(f.go({ navigate: true }), /abort/i)
  assert.deepEqual(f.inputs, ['invoke'])
})

test('explicit replacement verifies the full selection before inserting, without replay', async () => {
  for (const stale of [true, false]) {
    const f = desktop()
    f.value = 'Earlier query'
    f.stale = stale
    const result = await f.go({ replace: true })
    assert.deepEqual(f.inputs, stale ? ['pressKey'] : ['pressKey', 'typeText'])
    assert.equal(result.verified, !stale)
  }
})

test('app-only input requires a fresh focus and complete selection', async () => {
  for (const loseFocus of [true, false]) {
    const f = Object.assign(desktop(), { value: 'Earlier', atStart: true, keyboard: ['app'], loseFocus })
    const result = await f.go({ replace: true })
    assert.equal(result.verified, !loseFocus)
    assert.deepEqual(f.inputs, loseFocus ? ['pressKey', 'pressKey'] : ['pressKey', 'pressKey', 'typeText'])
  }
  const f = Object.assign(desktop(), { keyboard: [] })
  assert.equal((await f.go()).verified, false)
  assert.deepEqual(f.inputs, [])
})

test('partial typing may settle without another input, and a verified no-op sends none', async () => {
  const f = Object.assign(desktop(), { partial: true })
  assert.equal((await f.go()).verified, true)
  assert.deepEqual(f.inputs, ['typeText'])
  assert.equal((await f.go()).inputs, 0)
})

test('multiple eligible browser windows need a current user selection', async () => {
  const f = Object.assign(desktop(), { ambiguous: true })
  assert.equal((await f.go()).verified, false)
  f.ask = async (_, titles) => {
    assert.equal(titles.length, 2)
    return 0
  }
  assert.equal((await f.go()).verified, true)
  assert.deepEqual(f.inputs, ['typeText'])
})

test('a separate read-only answer hint is excluded only with matching editable text', () => {
  const state = { windowId: 'B', focusedWindowId: 'B' }
  const read = tree => searchEditor({ ...state, tree })?.value
  const raw = editor('Message Abstraction\u200b\n\n回车查看答案')
  const tree = raw.replace('  - [14]', [
    '        - [12] AXStaticText selectionWritable=true = "Message Abstraction"',
    '        - [13] AXStaticText selectionWritable=true = "\u200b"',
    '        - [16] AXStaticText expanded=false = "回车查看答案"',
    '  - [14]',
  ].join('\n'))
  assert.equal(read(tree), 'Message Abstraction')
  assert.equal(read(raw), undefined)
  assert.equal(read(tree.replace('[16] AXStaticText', '[16] AXStaticText selectionWritable=true')), undefined)
  assert.equal(read(tree.replace('= "Message Abstraction"', '= "Different"')), undefined)
  assert.equal(read(editor('回车查看答案\u200b\n')), '回车查看答案')
})
