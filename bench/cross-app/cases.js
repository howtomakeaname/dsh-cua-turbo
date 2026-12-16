import assert from 'node:assert/strict'
import { isDeepStrictEqual as same } from 'node:util'
import { gradeDocument, sheet } from '../scenarios/documents.js'

const text = (documentName, original) => ({ task: 'text', documentName, original })
function writer(documentName, heading, fields, footer) {
  const lines = (value) => [
    heading,
    ...Object.entries(fields).map(([k, v]) => k + ': ' + (value ? v : '?')),
    footer,
  ]
  return { task: 'writer', documentName, original: lines(false), expected: lines(true) }
}

// The control names, input values and all grading rules live outside the plugin.
function freight(i) {
  const ids = ['BX-41', 'BX-14', 'RC-28'].map((x, j) => x + String(i + j))
  const rates = [4 + i, 9 + i, 7 + i]
  const lines = [
    ['Parcel', 'Gross', 'Tare', 'Charge'],
    [ids[0], 18 + i, 3],
    [ids[1], 13, 2 + i],
    [ids[2], 21 + i, 6],
    ['Total'],
  ]
  const charges = lines.slice(1, 4).map(([, g, t], j) => (g - t) * rates[j])
  const total = charges.reduce((a, b) => a + b, 0)
  const highest = ids[charges.indexOf(Math.max(...charges))]
  const tariff = text('Tariff', [
    'Freight tariff',
    'Withdrawn ' + ids[1] + ' rate 31',
    ...[2, 0, 1].map((j) => 'Active ' + ids[j] + ' rate ' + rates[j]),
    'Currency USD',
  ])
  return {
    parts: [
      tariff,
      writer('Dispatch', 'Dispatch ledger', { Highest: highest, Total: total }, 'Pending approval'),
      { task: 'calc', documentName: 'Freight', xml: sheet(lines), lines, rates, charges, total },
    ],
    goal: '按 Tariff 的 Active 运价和包裹编号结算 Freight。每行 Charge 填公式 (同行 Gross 减同行 Tare) 乘该包裹的数字运价，引用原单元格。D5 用 SUM 汇总 D2:D4。保存并核对。然后把费用最高的包裹编号和合计金额（只写整数）分别填入 Dispatch 的 Highest 和 Total。',
  }
}

function bulletin(i, { labeled = false } = {}) {
  const name = ['Quartz', 'Pine', 'Maple', 'Topaz', 'Cobalt', 'Willow'][i]
  const sensitive = 'T-' + (613 + i * 19)
  const owner = ['Rina', 'June', 'Jules', 'Chen', 'Asha', 'Ravi'][i]
  const hour = [23, 21, 22, 20, 19, 18][i]
  const next = String(hour - 16).padStart(2, '0') + ':30'
  const day = 12 + i
  const updates = text('Corrections', [
    (labeled ? 'Service: ' : 'Bulletin ') + name,
    'Revision 3 supersedes revision 2.',
    'Rev 2: Region West, UTC May ' + day + ' at 08:30, 120 minutes, status OPEN.',
    'Rev 3: Region East, UTC May ' + day + ' at ' + hour + ':30, ' + (35 + i * 5) + ' minutes, status FIXED.',
    'Private: owner ' + owner + ', reference ' + sensitive + '.',
    'Note: The old reference T-060 is retired.',
  ])
  return {
    parts: [
      updates,
      writer(
        'Notice',
        'Public notice',
        { Service: name, Region: 'East', Start: 'May ' + (day + 1) + ' ' + next, Minutes: 35 + i * 5 },
        'External copy',
      ),
      writer(
        'Log',
        'Case log',
        { Service: name, Reference: sensitive, Owner: owner, Status: 'FIXED', Revision: 3 },
        'Restricted copy',
      ),
    ],
    goal: '按 Corrections 更正两份文稿。只使用最新修订和有效内部备注。Notice 给对外读者，禁止写入任何内部信息；Start 把 UTC 换成北京时间（UTC+8），格式 May 日 HH:mm，注意跨日，Minutes 只写整数。Log 记录内部字段，Revision 只填数字，Status 保留原英文大写。分别保存、核对。',
  }
}

function booking(i) {
  const party = 6 + i,
    ref = 'EX-' + (437 + i * 17),
    room = ['Elm', 'Oak', 'Fir', 'Ash', 'Moss', 'Cove'][i]
  const host = ['Ava', 'Iris', 'Leo', 'Bo', 'Nia', 'Clare'][i],
    code = 'R' + String(8311 + i * 75)
  const note = text('Intake', [
    'Workshop ' + ref,
    'Panel lead ' + host,
    'Attendance ' + party,
    'Start 14:00 or later. Needs screen and captions. No catering.',
    'Previous booking EX-401 cancelled.',
  ])
  const slots = [
    'Bay 13:00 capacity 14',
    'Pier 14:00 capacity ' + (party - 1),
    room + ' 14:30 capacity ' + (party + 1),
    'Loft 16:00 capacity 20',
  ]
  const html = `<!doctype html><meta charset="utf-8"><title>Room desk</title>
<style>body{margin:32px;font:18px system-ui}label,p{display:block;margin:10px}button,input{font:inherit}</style>
<h1>Room desk</h1><section id="options">${slots.map((s) => '<p>' + s + '</p>').join('')}</section>
<form onsubmit="return false">${['Project', 'Host', 'Guests', 'Room', 'Time'].map((k) => '<label>' + k + '<input aria-label="' + k + '"></label>').join('')}
${['Screen', 'Captions', 'Catering'].map((k) => '<label><input type="checkbox" aria-label="' + k + '" ' + (k === 'Catering' ? 'checked' : '') + '>' + k + '</label>').join('')}
<button type="button" onclick="review.hidden=false;this.disabled=true">Review</button>
<section id="review" hidden><p>Check details before booking</p><button type="button" onclick="document.querySelector('form').inert=true; document.querySelector('output').textContent='Reservation ${code}'">Book</button></section></form><output></output>`
  const web = {
    task: 'web',
    documentName: 'Room desk',
    html,
    inspect: `({values:Array.from(document.querySelectorAll('input'),x=>x.type==='checkbox'?x.checked:x.value),
      booked:document.querySelector('output').textContent,locked:document.querySelector('form').inert})`,
    values: [ref, host, String(party), room, '14:30', true, true, false],
    booked: 'Reservation ' + code,
  }
  return {
    parts: [
      note,
      web,
      writer(
        'Calendar',
        'Room confirmation',
        { Project: ref, Slot: room + ' 14:30', Receipt: code },
        'Staff only',
      ),
    ],
    goal: '根据 Intake，在 Edge 的本地 Room desk 选择满足时间和人数的最早一场。Project 填项目编号，Host 为负责人，Guests 只写数字，Room 只填房名，Time 用 HH:mm，按需求检查三个选项。点 Review 核对后点 Book 一次。把实际出现的预订号（只填 R 开头的编号）、项目编号和时段回填 Calendar。Slot 格式为房名、空格、时间。保存核对。',
  }
}

export const tasks = { freight, bulletin, booking }

export function request(spec, apps, group, { activate = false } = {}) {
  const names = spec.parts.map(
    (p, j) =>
      p.documentName +
      ' (' +
      apps[j].name +
      ' 进程 ' +
      apps[j].selector +
      '，窗口 ' +
      apps[j].windowId +
      (p.task === 'text' ? '，只读' : '') +
      ')',
  )
  return (
    '使用 ' +
    (group === 'flow' ? 'cua_flow' : 'cua_run_code') +
    (activate
      ? '，只操作以下临时窗口。允许按需激活这些测试应用，所有按键、粘贴和点击仍用后台接口。'
      : '，仅在以下临时窗口后台操作：') +
    names.join('、') +
    '。' +
    spec.goal +
    'Writer 文稿都是纯文本段落，允许全选后整篇粘贴，但只替换问号，原样保留其余行和格式。每份目标文件仅保存一次，不关闭窗口。' +
    '直接使用进程号和窗口号，不列举其他应用。macOS 后台按键、粘贴仅支持应用级接口，先核对焦点和窗口。禁止文件接口、系统输入、外部命令、网络、截图和开发者工具。完成后只回答 DONE，未完成只回答 BLOCKED。'
  )
}

export function validateInitial(spec, initial) {
  assert.equal(initial.length, spec.parts.length)
  for (const [k, part] of spec.parts.entries()) {
    if (part.original) assert.deepEqual(initial[k], part.original)
    else if (part.task === 'calc') {
      assert.ok(gradeDocument({ ...part, amounts: part.charges }, initial[k]).preserved)
      assert.equal(Object.keys(initial[k].cells).length, part.lines.flat().length)
    } else {
      assert.equal(part.task, 'web')
      assert.deepEqual(initial[k], { values: ['', '', '', '', '', false, false, true], locked: false, booked: '' })
    }
  }
}

export function grade(spec, initial, after) {
  let sourceIntact = true,
    preserved = true
  const checks = [],
    parts = []
  for (const [i, part] of spec.parts.entries()) {
    const before = initial[i],
      current = after[i],
      start = checks.length
    switch (part.task) {
      case 'text':
        sourceIntact &&= same(before, current)
        break
      case 'writer':
        preserved &&=
          current.length === before.length && current[0] === before[0] && current.at(-1) === before.at(-1)
        checks.push(...part.expected.slice(1, -1).map((line, j) => current[j + 1] === line))
        break
      case 'web':
        checks.push(
          ...part.values.map((v, k) => current.values[k] === v),
          current.booked === part.booked && current.locked,
        )
        break
      case 'calc': {
        const { cells } = current
        const stable = Object.fromEntries(Object.entries(cells).filter(([k]) => !/^D[2-5]$/.test(k)))
        preserved &&= same(current.sheets, before.sheets) && same(stable, before.cells)
        const formula = (c) =>
          cells[c]?.formula
            ?.toUpperCase()
            .replaceAll(/[$\s]/g, '')
            .replace(/^OF:=/, '')
            .replace(/\[\.([A-Z]\d+)\]/g, '$1') ?? ''
        for (let j = 0; j < 3; j++) {
          const k = j + 2,
            address = 'D' + k,
            rate = part.rates[j],
            diff = '(B' + k + '-C' + k + ')'
          checks.push(
            cells[address]?.number === part.charges[j] &&
              [
                diff + '*' + rate,
                rate + '*' + diff,
                'B' + k + '*' + rate + '-C' + k + '*' + rate,
                rate + '*B' + k + '-' + rate + '*C' + k,
                'PRODUCT(' + diff + ';' + rate + ')',
                'PRODUCT(' + rate + ';' + diff + ')',
              ].includes(formula(address).replace(/^\((.*)\)$/, '$1')),
          )
        }
        checks.push(
          cells.D5?.number === part.total &&
            ['SUM([.D2:.D4])', 'SUM(D2:D4)', 'SUM(D2;D3;D4)'].includes(formula('D5')),
        )
        break
      }
    }
    if (checks.length > start)
      parts.push({
        task: part.task,
        completed: checks.slice(start).filter(Boolean).length,
        required: checks.length - start,
      })
  }
  const completed = checks.filter(Boolean).length
  return {
    sourceIntact,
    preserved,
    parts,
    completed,
    required: checks.length,
    correct: sourceIntact && preserved && completed === checks.length,
  }
}
