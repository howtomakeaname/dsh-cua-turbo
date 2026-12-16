import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { launch } from '../apps/desktop.js'

const namespaces = ['office', 'table', 'text', 'draw', 'presentation'].map(k =>
  'xmlns:' + k + '="urn:oasis:names:tc:opendocument:xmlns:' +
  (k === 'draw' ? 'drawing' : k) + ':1.0"').join(' ') +
  ' xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"'

function flat(type, content) {
  return '<?xml version="1.0" encoding="UTF-8"?>' +
    '<office:document ' + namespaces + ' office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.' + type + '">' +
    '<office:body><office:' + type + '>' + content + '</office:' + type + '></office:body></office:document>'
}

export function sheet(rows) {
  const cell = value => '<table:table-cell office:value-type=' +
    (typeof value === 'number' ? '"float" office:value="' + value + '"' : '"string"') +
    '><text:p>' + value + '</text:p></table:table-cell>'
  return flat('spreadsheet', '<table:table table:name="Order"><table:table-column table:number-columns-repeated="4"/>' +
    rows.map(row => '<table:table-row>' + row.map(cell).join('') + '</table:table-row>').join('') + '</table:table>')
}

function deck(labels) {
  return flat('presentation', labels.map((label, i) =>
    '<draw:page draw:name="' + label + '"><draw:frame svg:x="2cm" svg:y="2cm" svg:width="20cm" svg:height="5cm">' +
    '<draw:text-box><text:p>' + label + '</text:p><text:p>Card ' + (i+1) +
    '</text:p></draw:text-box></draw:frame></draw:page>').join(''))
}

export function documentCase(task, i) {
  if (task === 'calc') {
    const lines = [['SKU','Units','Price','Amount'], ['BK-19', 7+i, 13], ['BK-91', 5, 21+i], ['CL-11', 11, 4+i], ['Total']]
    const amounts = lines.slice(1,4).map(([,units,price]) => units * price)
    return { task, lines, amounts, ext: 'ods', documentName: 'Order', xml: sheet(lines),
      goal: '在 Calc 订单中，给 D2 到 D4 分别填写引用同行 Units 和 Price 单元格的乘法公式，D5 用公式汇总这三个金额。' +
        '不能填固定数字，其他格子不变。保存到原工作簿，保持打开。' }
  }
  assert.equal(task, 'slides')
  const labels = i % 2 ? ['Overview','Review','Publish','Internal','End'] : ['Agenda','Internal','Release','Metrics','Next']
  const order = i % 2 ? [0,2,1,4] : [0,3,2,4]
  return { task, labels, order, ext: 'odp', documentName: 'Brief', xml: deck(labels),
    goal: '编辑打开的 Impress 演示文稿。删除且仅删除 Internal 这一页，将原来的 ' + labels[order[1]] +
      ' 页移到第 2 页。最终顺序为 ' + order.map(k=>labels[k]).join('、') +
      '。不要改动保留页的任何文字，保存到原文件，保持打开。' }
}

export function readDocument(path) {
  return JSON.parse(execFileSync('python3', [fileURLToPath(new URL('read-odf.py', import.meta.url)), path],
    { encoding: 'utf8', timeout: 5000 }))
}

export async function openDocument(folder, spec) {
  const app = await launch(folder, spec.task, spec)
  try {
    const path = join(folder, spec.documentName + '.' + spec.ext)
    const before = readDocument(path)
    if (spec.task === 'slides') {
      assert.deepEqual(before.pages, spec.labels.map((label, k) => [label, 'Card ' + (k + 1)]))
    } else {
      assert.ok(gradeDocument(spec, before).preserved)
      assert.equal(Object.keys(before.cells).length, spec.lines.flat().length)
    }
    return { ...app, inspect: () => gradeDocument(spec, readDocument(path)) }
  } catch (error) { await app.close(); throw error }
}

// Accept equivalent commuted products and sums, but not cached numbers alone.
function formulaMatches(cell, refs, op, value) {
  if (cell?.number !== value || !cell.formula) return false
  const f = cell.formula.toUpperCase().replace(/^OF:=/, '').replaceAll(/[$\s]/g, '')
    .replace(/\[\.([A-Z]+\d+)]/g, '$1')
  if (op === '+' && f === 'SUM([.D2:.D4])') return true
  if (op === '*' && f === 'PRODUCT([.' + refs[0] + ':.' + refs[1] + '])') return true
  const fn = op === '+' ? 'SUM' : 'PRODUCT'
  const actual = f.startsWith(fn + '(') && f.endsWith(')') ? f.slice(fn.length+1, -1).split(';') : f.split(op)
  return actual.sort().join(',') === [...refs].sort().join(',')
}

export function gradeDocument(spec, current) {
  if (spec.task === 'slides') {
    const expected = spec.order.map(k => [spec.labels[k], 'Card ' + (k + 1)])
    const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b)
    const preserved = expected.every(slide => current.pages.some(actual => equal(actual,slide)))
    const completed = expected.filter((x,i) => equal(x,current.pages[i])).length
    return { correct: completed === 4 && current.pages.length === 4 && preserved, completed, required: 4,
      preserved, pages: current.pages.length }
  }
  const { cells, sheets } = current
  const source = Object.fromEntries(spec.lines.flatMap((row,i) => row.map((v,j) => ['ABCD'[j]+(i+1),v])))
  const preserved = sheets.join() === 'Order' && Object.entries(source).every(([address,value]) =>
    (cells[address]?.number ?? cells[address]?.text) === value && !cells[address]?.formula) &&
    Object.keys(cells).every(k => Object.hasOwn(source,k) || /^D[2-5]$/.test(k))
  const checks = spec.amounts.map((value,i) => formulaMatches(cells['D'+(i+2)], ['B'+(i+2),'C'+(i+2)], '*',value))
  checks.push(formulaMatches(cells.D5,['D2','D3','D4'],'+',spec.amounts.reduce((a,b)=>a+b)))
  return { correct: preserved && checks.every(Boolean), completed: checks.filter(Boolean).length, required: 4, preserved }
}
