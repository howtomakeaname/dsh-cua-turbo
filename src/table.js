import { createHash } from 'node:crypto'

// Read-only relational operations on a complete, small, delimited AX document.
// No code execution, fuzzy column matches or floating point money calculations.
const tuple = (description, n) => ({ type: 'array', items: { type: 'string' }, minItems: n, maxItems: n, description })
export const tableSchema = {
  type: 'object', additionalProperties: false,
  description: 'observe only. Compute from visible delimited paragraphs before transferring data. Returns rows, count and exact numeric sums. Use exact column names.',
  properties: {
    latest: tuple('First retain the highest numeric version per key [keyColumn,versionColumn].', 2),
    where: { type: 'array', items: tuple('Exact [column,value] condition. All conditions must hold.', 2), maxItems: 16 },
    subtract: tuple('Create a numeric column [minuendColumn,subtrahendColumn,newName].', 3),
    above: tuple('Strict numeric filter [column,threshold as string] after subtraction.', 2),
    sort: tuple('Numeric sort [column,"desc" or "asc"] after filtering.', 2),
  },
}

function validTuple(pair, size) {
  return Array.isArray(pair) && pair.length === size && pair.every(v =>
    typeof v === 'string' && v.length <= 256 && v.trim() && !/[\r\n\0]/.test(v))
}

export function validateTable(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) ||
      Object.keys(spec).some(key => !Object.hasOwn(tableSchema.properties, key))) {
    throw new Error('Invalid table query. Use only latest, where, subtract, above and sort. Count and sums are automatic. Keep all requested filters in one query.')
  }
  for (const [key, value] of Object.entries(spec)) {
    if (key === 'where') {
      if (!Array.isArray(value) || value.length > 16 || value.some(pair => !validTuple(pair, 2))) {
        throw new Error('Use where=[[column,value],...] with exact text')
      }
    } else if (!validTuple(value, key === 'subtract' ? 3 : 2)) throw new Error('Invalid table option ' + key)
  }
  if (spec.sort && !['asc', 'desc'].includes(spec.sort[1])) throw new Error('Expected asc or desc sort')
}

export function parseTable(paragraphs) {
  if (!paragraphs || paragraphs.length < 2) return
  const candidates = []
  for (const separator of [' | ', ' / ', ' ; ']) {
    const offset = paragraphs[0].includes(separator) ? 0 : 1
    const [columns, ...rows] = paragraphs.slice(offset).map(s => s.split(separator).map(c => c.trim()))
    if (columns.length < 2 || columns.length > 16 || !rows.length || columns.some(s => !s || s.length > 64)) continue
    if (new Set(columns).size !== columns.length || rows.some(r => r.length !== columns.length || r.includes(''))) continue
    candidates.push({ columns, rows })
  }
  if (candidates.length === 1) return candidates[0]
}

// Only use clear before/after headings and one-to-one, exact matches. A
// source can veto a suspicious transfer, but must never pick the target.
const digest = value => createHash('sha256').update(value).digest('hex')
export function renameIndex(table) {
  if (!table?.rows.length) return
  const headings = table.columns.map(s => s.toLowerCase().replace(/[ _-]/g, ''))
  const unique = pattern => {
    const keys = headings.flatMap((heading, i) => pattern.test(heading) ? [i] : [])
    return keys.length === 1 ? keys[0] : -1
  }
  const old = unique(/^(old|original|previous)(name|title)?$|^(旧|原)(名|名称|标题)$/)
  const next = unique(/^new(name|title)?$|^新(名|名称|标题)$/)
  if (old < 0 || next < 0) return
  const names = new Set(), mapping = new Map()
  for (const row of table.rows) {
    const from = digest(row[old]), to = digest(row[next])
    if (names.has(from) || mapping.has(to)) return
    names.add(from)
    mapping.set(to, from)
  }
  return { names, mapping }
}

export function checkRename(index, request) {
  if (!index || request.op !== 'apply' || request.mode !== 'background' ||
      request.frame || request.read || !request.items) return
  for (const [i, item] of request.items.entries()) {
    const expected = index.mapping.get(digest(item.until.trim()))
    if (!expected || !item.fields.some(([, value]) => value === item.until)) continue
    const requested = digest(item.menu.trim())
    if (index.names.has(requested) && requested !== expected) {
      throw new Error('Row mismatch in item ' + (i + 1) + '. No input sent. The old and new names belong to different rows of the observed table. Check the original request and source before proceeding.')
    }
  }
}

const decimal = /^-?\d{1,20}(?:\.\d{1,6})?$/
function units(text) {
  if (!decimal.test(text)) throw new Error('Expected plain decimals with at most six fractional digits')
  const [whole, fraction = ''] = text.split('.')
  return BigInt(whole + fraction.padEnd(6, '0'))
}

function format(value) {
  const digits = (value < 0n ? -value : value).toString().padStart(7, '0')
  const fraction = digits.slice(-6).replace(/0+$/, '')
  return (value < 0n ? '-' : '') + digits.slice(0, -6) + (fraction ? '.' + fraction : '')
}

export function evaluateTable(table, spec) {
  validateTable(spec)
  if (!table) throw new Error('Need a complete visible table with a unique header and uniform columns')
  const columns = [...table.columns]
  let rows = [...table.rows]
  const column = label => {
    const index = columns.indexOf(label)
    if (index < 0) throw new Error('Unknown table column. Use the exact observed headings.')
    return index
  }
  if (spec.latest) {
    const [key, version] = spec.latest.map(column)
    const selected = new Map()
    for (const row of rows) {
      const current = selected.get(row[key])
      const v = units(row[version])
      if (!current || v > current.v) selected.set(row[key], { row, v, tie: false })
      else if (v === current.v) current.tie = true
    }
    rows = [...selected.values()].map(item => {
      if (item.tie) throw new Error('Ambiguous highest version for the same key')
      return item.row
    })
  }
  const retained = rows.length
  for (const [key, value] of spec.where ?? []) {
    const index = column(key)
    rows = rows.filter(r => r[index] === value)
  }
  if (spec.subtract) {
    const [a, b, name] = spec.subtract
    if (columns.includes(name)) throw new Error('Computed name already in use')
    const left = column(a), right = column(b)
    columns.push(name)
    rows = rows.map(row => [...row, format(units(row[left]) - units(row[right]))])
  }
  if (spec.above) {
    const index = column(spec.above[0]), threshold = units(spec.above[1])
    rows = rows.filter(row => units(row[index]) > threshold)
  }
  if (spec.sort) {
    const index = column(spec.sort[0]), direction = spec.sort[1] === 'desc' ? -1 : 1
    const ordered = rows.map(row => ({ row, value: units(row[index]) }))
    rows = ordered.sort((a, b) => direction * (a.value === b.value ? 0 : a.value < b.value ? -1 : 1)).map(x => x.row)
  }
  const sums = Object.fromEntries(columns.flatMap((label, i) =>
    rows.length && rows.every(r => decimal.test(r[i])) ? [[label, format(rows.reduce((n, r) => n + units(r[i]), 0n))]] : []))
  return { applied: spec, sourceCount: table.rows.length, retained, count: rows.length, columns, rows, sums }
}
