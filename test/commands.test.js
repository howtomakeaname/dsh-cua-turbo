import test from 'node:test'
import assert from 'node:assert/strict'
import { parsePlan, command, shortcut, grammar, plannerGrammar } from '../src/commands.js'
import { decode } from '../src/stream.js'

const delta = text => ({ type: 'text-delta', index: 1, text })
const finish = { type: 'finish', reason: { kind: 'stop' } }
const signal = new AbortController().signal
const read = chunks => Array.fromAsync(decode(chunks, signal))

test('the background planner never advertises foreground activation', () => {
  assert.doesNotMatch(plannerGrammar('background'), /\bactivate\b/)
  assert.match(plannerGrammar('drive'), /\bactivate\b/)
  assert.equal(plannerGrammar('drive'), grammar)
})

test('coordinates, modifiers, literal data, full-plan validation', () => {
  assert.deepEqual(command('click 0 999 right'), { op: 'click', x: 0, y: 999, kind: 'right' })
  assert.deepEqual(command('key Cmd+shift+T'), { op: 'key', key: 't', mods: ['command', 'shift'] })
  assert.equal(command('set 12  你好 "  ').text, ' 你好 "  ')
  assert.equal(command('scroll down 8').dy, -8)
  for (const s of ['click 1000 1', 'key a+b', 'key cmd+command+d', 'scroll down 11',
    'drag 2 3 4', 'type a\0b', 'wait 0', 'move -1 2', 'done\nclick 2',
    'show now\ntype ok', 'set 1', 'eval foo', 'done ', 'move 0 0\n'.repeat(33)]) {
    assert.throws(() => parsePlan(s), s)
  }
})

test('set-json decodes exactly one single-line value while ordinary set preserves quotes', () => {
  assert.equal(command('set 2 "Blue River"').text, '"Blue River"')
  assert.equal(command('set-json 2 "Blue River"').text, 'Blue River')
  assert.equal(command('set-json [2] " \\"Blue\\" "').text, ' "Blue" ')
  for (const value of ['""', 'null', '12', '[]', 'a', '"a\\nb"', '"x\\u0000"', '"x" "y"']) {
    assert.throws(() => command('set-json 2 ' + value))
  }
})

test('common key aliases from models map to direction keys', () => {
  for (const line of ['Left', 'key Left', 'press ArrowLeft', 'pressKey arrowleft']) {
    assert.deepEqual(command(line), { op: 'key', key: 'left', mods: [] }, line)
  }
  assert.deepEqual(command('press ArrowUp'), { op: 'key', key: 'up', mods: [] })
  assert.deepEqual(command('pressKey cmd+a'), { op: 'key', key: 'a', mods: ['command'] })
  assert.deepEqual(command('key Page_Down'), command('key pagedown'))
  assert.deepEqual(command('key shift+Page_Up'), command('key shift+pageup'))
  assert.throws(() => command('Left 2'), /Invalid command/)
})

test('whole-goal local matching', () => {
  assert.equal(shortcut('向下滚动 2行').dy, -2)
  assert.equal(shortcut('输入“你好”').text, '你好')
  assert.equal(shortcut('press cmd+t').key, 't')
  assert.equal(shortcut('点击“搜索”').text, '搜索')
  assert.equal(shortcut('scroll down then send'), null)
})

test('a command executes before the next chunk is requested', async () => {
  let first = false
  async function* chunks() {
    yield delta('type 你')
    yield delta('好\r\nkey c')
    assert.ok(first)
    yield delta('md+a')
    yield { type: 'block-end', index: 1, block: { type: 'text', text: 'type 你好\r\nkey cmd+a' } }
    yield finish
  }
  const result = []
  for await (const step of decode(chunks(), signal)) {
    first = true
    result.push(step)
  }
  assert.deepEqual(result, parsePlan('type 你好\nkey cmd+a'))
})

test('discard interrupted tails and reject revised output, oversized rows and tool calls', async () => {
  for (const end of [[], [{ type: 'finish', reason: { kind: 'max-tokens' } }],
    [{ type: 'block-end', index: 1, block: { type: 'text', text: 'click 0 0' } }],
    [delta('z'.repeat(5000))], [{ type: 'tool-call-delta' }]]) {
    const seen = []
    await assert.rejects(async () => {
      for await (const step of decode([delta('wait 1\ntype partial'), ...end], signal)) seen.push(step)
    })
    assert.deepEqual(seen, [command('wait 1')])
  }
})

test('block-only adapters and cancellation between rows', async () => {
  assert.deepEqual(await read([{ type: 'block-end', block: { type: 'text', text: 'done' } }, finish]), [{ op: 'done' }])
  const ctl = new AbortController()
  const it = decode([delta('wait 1\nwait 2\n'), finish], ctl.signal)
  await it.next()
  ctl.abort()
  await assert.rejects(it.next(), { name: 'AbortError' })
})

test('the streamed planner grammar exposes exact labels and paragraph replacement', () => {
  for (const part of ['fill FIELD_LABEL = VALUE', 'check CHECKBOX_LABEL', 'uncheck CHECKBOX_LABEL',
    'find UNIQUE_LABEL', 'menu UNIQUE_ITEM_NAME', 'replace-lines', 'refresh', 'done']) {
    assert.ok(grammar.includes(part), part)
  }
  assert.equal(parsePlan('fill Title = Blue\ncheck Sound\nfind Save\ndone').length, 4)
  assert.equal(parsePlan('key cmd+a\nreplace-lines [["Old","New"]]\nkey cmd+s').length, 3)
})

test('invalid streamed lines report the line number and excerpt', async () => {
  await assert.rejects(read([delta('find Increment\nclick 2000 1\n'), finish]), /line 2: click 2000 1/)
})

test('the planner grammar keeps commands on one line and points multiline text at paste-json', () => {
  assert.match(grammar, /Never put a raw line break inside a command/)
  assert.match(grammar, /paste-json "line1\\nline2"/)
  assert.ok(grammar.includes('replace-lines'))
  assert.equal(command('paste-json "line1\\nline2"').text, 'line1\nline2')
})
