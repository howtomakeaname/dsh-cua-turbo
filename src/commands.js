// Keep the planner language closed. All user strings remain data through dispatch.
export const plannerGrammar = mode => `One command per line. Coordinates are integers in window thousandths (0..999).
fill FIELD_LABEL = VALUE | check CHECKBOX_LABEL | uncheck CHECKBOX_LABEL | find UNIQUE_LABEL | menu UNIQUE_ITEM_NAME
invoke ID | click ID | click X Y [double|right] | move X Y
hold X Y MS | drag X Y X Y | scroll down|up|left|right LINES [X Y] (1..10)
type TEXT | paste TEXT | paste-json JSON_STRING | set ID TEXT | set-json ID JSON_STRING | select ID TEXT | key cmd+shift+a
replace-lines [["OLD LINE","NEW LINE"],...] on fully selected plain text only
show | ${mode === 'background' ? '' : 'activate | '}wait MS (1..2000) | expect VISIBLE_TEXT | expect CHECKBOX_LABEL = 0|1 | refresh | done
IDs are from [ID] in the current accessibility tree. Labels are exact full control titles without quotes.
When activeCell is present, navigate by arrow keys. Check the exact address before typing with a line like expect activeCell=B3.
Text is literal after one space on the same line. Never put a raw line break inside a command.
For a single-line field, prefer set-json 4 "Blue River". Plain set 4 Blue River treats any quotes as literal input.
For several lines of text use one paste-json command with a JSON string, for example paste-json "line1\\nline2".
Use refresh to end a burst and request another observation. Use done to request verification.`

export const grammar = plannerGrammar()

export const limits = Object.freeze({ lines: 32, line: 4096, total: 16384 })
const modifiers = new Map(Object.entries({
  cmd: 'command', command: 'command', ctrl: 'control', control: 'control',
  alt: 'option', option: 'option', shift: 'shift', win: 'win', fn: 'fn',
}))

export function command(line) {
  if (typeof line !== 'string' || !line.trim() || line.length > limits.line ||
      /[\x00-\x1f\x7f\u2028\u2029]/u.test(line)) throw new Error('Invalid command line')
  const [rawOp, ...args] = line.trimStart().split(' ')
  const lowerOp = rawOp.toLowerCase()
  const op = ['press', 'presskey'].includes(lowerOp) ? 'key'
    : ['left', 'right', 'up', 'down'].includes(lowerOp) && !args.length ? 'key' : rawOp
  if (op === 'key' && rawOp !== 'key' && !args.length) args.push(rawOp)
  const invalid = () => { throw new Error('Invalid command or arguments. Check the line grammar.') }
  const count = (...sizes) => { if (!sizes.includes(args.length)) invalid() }
  const int = (s, max, min = 0) => {
    if (!/^\d{1,6}$/.test(s) || +s < min || +s > max) invalid()
    return +s
  }
  const id = () => {
    const bracketed = /^\[([\w.:-]{1,96})\]$/.exec(args[0])
    if (bracketed) return bracketed[1]
    if (!/^[\w.:-]{1,96}$/.test(args[0] ?? '')) invalid()
    return args[0]
  }
  const text = (start = 0) => {
    const value = args.slice(start).join(' ')
    if (!value.length) invalid()
    return value
  }
  const point = (i = 0) => ({ x: int(args[i], 999), y: int(args[i + 1], 999) })
  switch (op) {
    case 'invoke':
      count(1)
      return { op, id: id() }
    case 'click':
      if (args.length === 1) return { op, id: id() }
      count(2, 3)
      if (args.length === 3 && !['double', 'right'].includes(args[2])) invalid()
      return { op, ...point(), kind: args[2] ?? 'left' }
    case 'hold':
      count(3)
      return { op, ...point(), ms: int(args[2], 2000, 1) }
    case 'move':
      count(2)
      return { op, ...point() }
    case 'drag':
      count(4)
      return { op, from: point(), to: point(2) }
    case 'scroll': {
      count(2, 4)
      const direction = args[0]
      if (!['up', 'down', 'left', 'right'].includes(direction)) invalid()
      const n = int(args[1], 10, 1)
      return { op, ...(args.length === 2 ? { x: 500, y: 500 } : point(2)),
        dx: direction === 'left' ? n : direction === 'right' ? -n : 0,
        dy: direction === 'up' ? n : direction === 'down' ? -n : 0 }
    }
    case 'key': {
      count(1)
      const parts = args[0].toLowerCase().split('+')
      const aliases = { arrowleft: 'left', arrowright: 'right', arrowup: 'up', arrowdown: 'down',
        page_up: 'pageup', page_down: 'pagedown' }
      const name = parts.pop()
      const key = aliases[name] ?? name
      const mods = parts.map(k => modifiers.get(k))
      if (mods.includes(undefined) || new Set(mods).size !== mods.length ||
          !/^(?:[a-z0-9._,;\-=/\[\]]|f(?:[1-9]|1[0-9]|20)|enter|return|tab|space|esc|escape|backspace|delete|forwarddelete|up|down|left|right|home|end|pageup|pagedown)$/.test(key)) invalid()
      return { op, key, mods }
    }
    case 'replace-document': case 'replace-lines': {
      let changes
      try { changes = JSON.parse(text()) } catch { invalid() }
      if (!Array.isArray(changes) || changes.length < 1 || changes.length > limits.lines ||
          changes.some(pair => !Array.isArray(pair) || pair.length !== 2 ||
            pair.some(s => typeof s !== 'string' || !s || /[\x00-\x1f\x7f]/.test(s))) ||
          (op === 'replace-document' ? changes.length < 2 :
            new Set(changes.map(([key]) => key)).size !== changes.length)) invalid()
      return { op, changes }
    }
    case 'paste-json': {
      let value
      try { value = JSON.parse(text()) } catch { invalid() }
      if (typeof value !== 'string' || !value.length || /[\x00-\x08\x0b-\x1f\x7f]/u.test(value)) invalid()
      return { op: 'paste', text: value }
    }
    case 'type': case 'paste':
      return { op, text: text() }
    case 'expect': case 'menu': case 'find':
      if (!text().trim()) invalid()
      return { op, text: text().trim() }
    case 'submit':
      if (!text().trim()) invalid()
      return { op: 'save', name: text().trim() }
    case 'check': case 'uncheck':
      if (!text().trim()) invalid()
      return { op, name: text().trim() }
    case 'fill': {
      const value = text()
      const i = value.indexOf(' = ')
      if (i <= 0 || !value.slice(0, i).trim() || i + 3 === value.length) invalid()
      return { op, name: value.slice(0, i).trim(), text: value.slice(i + 3) }
    }
    case 'set-json': {
      let value
      try { value = JSON.parse(text(1)) } catch { invalid() }
      if (typeof value !== 'string' || !value.length || /[\x00-\x1f\x7f\u2028\u2029]/u.test(value)) invalid()
      return { op: 'set', id: id(), text: value, jsonValue: true }
    }
    case 'set': case 'select':
      return { op, id: id(), text: text(1) }
    case 'wait':
      count(1)
      return { op, ms: int(args[0], 2000, 1) }
    case 'show': case 'activate': case 'done': case 'refresh':
      count(0)
      return { op }
    default:
      invalid()
  }
}

export function parsePlan(input) {
  if (typeof input !== 'string' || input.length > limits.total) throw new Error('Invalid plan length')
  const lines = input.split(/\r?\n/u).filter(s => s.trim())
  if (!lines.length || lines.length > limits.lines) throw new Error('Expected 1..32 commands')
  // Dialog boundaries belong to complete plans only. Streaming planners
  // cannot add a field capture or start another item before validation.
  const steps = lines.map(line => {
    if (!line.startsWith('end-dialog ') && !line.startsWith('read-field ')) return command(line)
    const literal = s => typeof s === 'string' && s.trim() && !/[\x00-\x1f\x7f\u2028\u2029]/u.test(s)
    if (line.length > limits.line || !literal(line)) throw new Error('Invalid dialog step')
    if (line.startsWith('read-field ')) {
      const name = line.slice(11).trim()
      if (!name) throw new Error('Expected field label')
      return { op: 'read-field', name }
    }
    const pair = JSON.parse(line.slice(11))
    if (!Array.isArray(pair) || pair.length !== 2 || !literal(pair[0]) ||
      (pair[1] !== null && !literal(pair[1]))) throw new Error('Invalid dialog boundary')
    return { op: 'save', name: pair[0], receipt: pair[1] }
  })
  if (steps.some(s => s.op === 'read-field' || s.receipt !== undefined)) {
    const invalid = () => { throw new Error('Expected complete, separate dialog plans') }
    const reading = steps.some(s => s.op === 'read-field')
    let i = 0, count = 0
    while (i < steps.length) {
      if (++count > 6 || steps[i++]?.op !== 'menu' || steps[i]?.op !== 'find') invalid()
      while (steps[i]?.op === 'find') i++
      const action = reading ? 'read-field' : 'fill'
      if (steps[i]?.op !== action) invalid()
      while (steps[i]?.op === action) i++
      const last = steps[i++]
      if (last?.op !== 'save' || (reading ? last.receipt !== null || !/^(cancel|取消)$/i.test(last.name)
        : !last.receipt)) invalid()
    }
  }
  if (steps.slice(0, -1).some(isEnd)) throw new Error('Commands after end of burst')
  return steps
}

export const isEnd = step => step.op === 'done' || step.op === 'refresh'

// Fast path only for unambiguous, complete instructions. Never match a substring of a goal.
export function shortcut(input) {
  const goal = input.trim()
  const scroll = /^(?:scroll (up|down|left|right)|向([上下左右])滚动)\s*(\d+)?(?: lines?| ?行)?$/i.exec(goal)
  if (scroll) {
    const direction = scroll[1]?.toLowerCase() ?? ({ 上: 'up', 下: 'down', 左: 'left', 右: 'right' })[scroll[2]]
    return command('scroll ' + direction + ' ' + (scroll[3] ?? '3'))
  }
  if (/^(?:zoom in|放大)$/i.test(goal)) return command('key cmd+=')
  if (/^(?:zoom out|缩小)$/i.test(goal)) return command('key cmd+-')
  const type = /^(?:type |输入\s*)["“]([^"”\n]+)["”]$/i.exec(goal)
  if (type) return command('type ' + type[1])
  const key = /^(?:press |按下\s*)(\S+)$/i.exec(goal)
  if (key) return command('key ' + key[1])
  const label = /^(?:click |点击\s*)["“]([^"”\n]+)["”]$/i.exec(goal)
  if (label) return command('find ' + label[1])
  if (/^(?:next tab|下一个标签页)$/i.test(goal)) return command('key ctrl+tab')
  if (/^(?:previous tab|上一个标签页)$/i.test(goal)) return command('key ctrl+shift+tab')
  return null
}
