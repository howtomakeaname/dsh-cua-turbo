import { execFileSync, spawn } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { readFileSync, mkdirSync, mkdtempSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { launch, closeApp } from '../apps/desktop.js'
import { officeCase, readItems, grade } from '../office/tasks.js'
import { metrics } from '../../src/run.js'
import { conversation } from '../../src/realtime/session.js'
import { apiKey, connectSeed } from '../../src/realtime/seed.js'
import { startBackend } from '../../src/client/backend.js'
import { createDesktop } from '../../src/client/controller.js'
import { trace } from './trace.js'

const lab = fileURLToPath(new URL('../../.local/seed-realtime-lab/', import.meta.url))
function scenario(name, i) {
  if (name === 'sight') {
    const numbers = [randomInt(1000, 5000), randomInt(5000, 10000)]
    const original = ['ALPHA ' + numbers[0]]
    return { task: name, numbers,
      source: { task: 'writer', documentName: 'Report', original },
      destination: { task: 'bookmarks', bookmarks: [{ name: 'BETA ' + numbers[1], url: 'https://example.invalid/test' }] },
      voice: '请只看屏幕，不要操作。左边文档和右边书签上各有一个四位数。按从左到右的顺序，只回答两组阿拉伯数字。' }
  }
  if (name === 'audit' || name === 'rollout') {
    const spec = officeCase(name, i)
    const wave = i % 2 ? 'Green' : 'Blue'
    spec.voice = name === 'audit'
      ? '帮我跨应用核对一下。先读审计文档里列出的三条书签，去 Chrome 书签管理器逐个查网址末尾的数字，查完取消，别改书签也别打开网址。把实际数字填回文档，和预期相同写 OK，否则写 DIFF。统计不匹配的条数填在下方。保存文档再核对一遍。'
      : '帮我跨应用处理这批变更。先读文档中的发布清单，只处理批次为 ' + wave + '、状态为 READY 的行。然后去 Chrome 书签管理器按旧名称找出对应书签，按清单同时修改名称和网址，逐个保存。其他书签和顺序保持原样，最后核对修改。'
    return spec
  }
  if (name === 'ledger') return { ...officeCase(name, i),
    voice: '帮我用两个文档做对账。读台账 Ledger，按编号只取最新版本，筛选结算单所在地区，状态为 OK 而且扣退款后净额为正的记录。把入选编号按净额从大到小，用英文逗号加空格分开。把编号、笔数、总金额、退款合计、净额合计、最大净额的编号填到 Settlement 的六个问号里，保留其他内容，保存并复查。' }
  const original = ['季度报告', '编号: QA-' + (301 + i), '销售: ' + (4200 + i * 150), '退款: 320',
    '净额: ?', '预留: ?', '结余: ?', '负责人: 待定', '进度: 草稿', '复核: 待签字']
  const net = 3880 + i * 150
  const expected = [...original.slice(0, 4), '净额: ' + net, '预留: ' + net / 10, '结余: ' + net * 9 / 10,
    '负责人: 李明', '进度: 已核对', original.at(-1)]
  return { task: name, destination: { task: 'writer', documentName: 'Report', original, expected },
    voice: '麻烦在 LibreOffice 里编辑当前季度报告。用销售减去退款算净额，预留净额的百分之十，再把扣掉预留后的结余也填好。负责人换成李明，进度改成已核对。保持原格式，保留其他行，保存原文件再检查。' }
}
async function trial(name, i) {
  const spec = scenario(name, i)
  const root = mkdtempSync('/private/tmp/speech-office-')
  const startFile = join(root, 'voice.aiff'), pcm = join(root, 'voice.pcm')
  const apps = {}, ctl = new AbortController(), events = []
  let latestAnswer, sock, proc, ready = false, start = Date.now(), done, desk, live, error
  const mark = (event, details = {}) => events.push({ time: Date.now(), event, ...details })
  const fail = e => { error = e; ctl.abort(e) }
  const state = () => Object.fromEntries(Object.entries(apps).map(([k, app]) => [k, readItems(app, spec[k])]))
  try {
    const key = await apiKey()
    execFileSync('say', ['-v', 'Tingting', '-r', '230', '-o', startFile, spec.voice])
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', startFile, '-ac', '1', '-ar', '16000', '-f', 's16le', pcm])
    const audio = readFileSync(pcm)
    for (const part of ['source', 'destination']) if (spec[part]) {
      apps[part] = await launch(join(root, part), spec[part].task, { ...spec[part], bookmarkManager: true })
    }
    await delay(1800)
    const before = state()
    const dest = apps.destination
    const targets = Object.values(apps).map(a => a.selector)
    const frames = join(root, 'frames')
    mkdirSync(frames)
    // Only bound test windows can contribute pixels. No user desktop.
    const sheet = spec.destination.task === 'writer' ? 'destination' : 'source'
    const paired = !!apps.source && (name === 'sight' || process.env.FLOW_SCENE !== 'sheet')
    const windows = (paired ? ['source', 'destination'] : [sheet])
      .flatMap(part => [apps[part].selector, spec[part].documentName ?? 'bookmarks'])
    proc = spawn(join(lab, paired ? 'pair-scene' : 'office-window'), [...windows, frames],
      { stdio: ['pipe', 'ignore', 'pipe'] })
    let captureError = ''
    proc.stderr.on('data', b => { captureError += b.toString().slice(0, 130) })
    for (let n = 0; n < 200 && !proc.signalCode && proc.exitCode == null && !existsSync(join(frames, '0.jpg')); n++) await delay(70)
    if (!existsSync(join(frames, '0.jpg'))) throw new Error('Cannot capture isolated window ' + captureError.slice(0, 140))
    const info = Object.entries(apps).map(([part, app]) => app.name + ' ' +
      (spec[part].documentName ? spec[part].documentName + '.odt' : '书签管理器') + ' 的进程号 ' + app.selector).join('，')
    const startWorker = async signal => {
      process.env.SKYDIVE_TRIAL = JSON.stringify({ targets, root })
      const worker = await startBackend(signal, new URL('./long-worker.js', import.meta.url))
      return { async run(kind, input, ...rest) {
        mark('worker', { kind })
        if (kind === 'window') {
          if (targets.length !== 1 || !/^(?:LibreOffice(?: Writer)?|Writer|写作器|文本文档)$/i.test(input.app)) {
            mark('scope-rejected', { app: input.app })
            throw new Error('Unbound window')
          }
          input = { ...input, app: dest.selector }
        } else if (kind === 'task') input = '只允许指定窗口，' + info + '。使用进程号定位。' + input
        else throw new Error('Out of scope')
        return worker.run(kind, input, ...rest)
      } }
    }
    if (name !== 'sight') desk = createDesktop(e => {
      if (e.approval && e.choices) {
        const windows = JSON.parse(e.choices)
        const matches = windows.filter(w => w.startsWith(spec.destination.documentName + '.odt  ·'))
        const index = matches.length === 1 ? windows.indexOf(matches[0]) : -1
        mark('window-choice', { count: windows.length, chosen: index >= 0 })
        desk.handle({ event: 'approval', id: e.approval, allow: index >= 0 ? 'yes' : 'no', choice: String(index) })
      } else if (e.approval) {
        const subject = e.detail.split('\n')[0]
        if (subject.startsWith('语音中包含限制条件')) {
          const allowed = name === 'audit' && e.detail.endsWith(events.findLast(x => x.event === 'asr')?.text)
          mark('review', { allowed })
          desk.handle({ event: 'approval', id: e.approval, allow: allowed ? 'yes' : 'no' })
          return
        }
        const allowed = (targets.includes(subject) || Object.values(apps).some(app => app.name === subject)) && !Object.values(apps).some(a => !existsSync(a.profile))
        mark('approval', { allowed })
        desk.handle({ event: 'approval', id: e.approval, allow: allowed ? 'yes' : 'no' })
      }
      if (e.result) mark('panel', { message: e.result.slice(0, 160) })
      if (e.running === 'no') done = Date.now()
    }, ctl.signal, { start: startWorker, open: async () => { throw new Error('No app launch allowed') } })
    const screen = { enabled: !!desk, earlyOpen: !!desk, task: desk?.run, follow: desk?.follow,
      click: async () => ({ status: 'blocked' }) }
    live = conversation({ screen, signal: ctl.signal, stats: metrics(), fail, notify(e) { if (e.answer) latestAnswer = e.answer },
      send: event => {
        if (event.type === 'session.update') mark('revoke')
        if (event.items) mark('ack', { statuses: event.items.map(item => JSON.parse(item.content[0].text).status) })
        sock.send(event)
      } })
    sock = connectSeed({ key, signal: ctl.signal, initial: live.initial, onFailure: fail, onEvent(e) {
      if (e.type === 'session.created') ready = true
      if (e.type === 'response.done' || e.type === 'response.canceled') mark(e.type)
      if (e.type.endsWith('transcription.completed')) mark('asr', { text: e.transcript ?? e.text })
      if (e.type.endsWith('arguments.done')) mark('seed', { tools: [e.items].flat().map(item => ({
        name: item.function?.name ?? item.name, args: item.function?.arguments ?? item.arguments })) })
      live.receive(e)
    } })
    while (!ready && !ctl.signal.aborted) await delay(20)
    start = Date.now() + 600
    let index = -1, sent = 0, dropped = 0
    for (let n = -30; n < 6800; n++) {
      if (done && Date.now() - done > 1800) break
      if (Date.now() > start + audio.length / 32 + 10000 && !events.some(e => e.event === 'worker')) break
      const remain = start + n * 20 - Date.now()
      if (remain > 0) await delay(remain)
      if (ctl.signal.aborted) break
      if (proc.exitCode != null || proc.signalCode) throw new Error('Lost isolated capture')
      const chunk = Buffer.alloc(640)
      if (n >= 0 && n * 640 < audio.length) audio.copy(chunk, 0, n * 640, n * 640 + 640)
      sock.audio(chunk.toString('base64'))
      if (n % 28 === 0) {
        while (existsSync(join(frames, (index + 1) + '.jpg'))) index++
        const latest = readFileSync(join(frames, index + '.jpg')).toString('base64')
        if (sock.image(latest)) sent++
        else dropped++
      }
    }
    // Chrome batches writes to its profile. Read persisted state after a flush.
    if (spec.destination.task === 'bookmarks' || spec.source?.task === 'bookmarks') {
      await delay(3200)
      await (spec.destination.task === 'bookmarks' ? apps.destination : apps.source).close()
    }
    const final = state()
    const workerLog = join(root, 'worker.jsonl')
    if (existsSync(workerLog)) events.push(...readFileSync(workerLog, 'utf8').trim().split('\n').map(JSON.parse))
    events.sort((a,b) => a.time - b.time)
    for (const event of events) event.time -= start
    const score = name === 'sight' ? {
      numbers: spec.numbers,
      correct: sent > 0 && latestAnswer?.match(/\d+/g)?.join(' ') === spec.numbers.join(' ') && !live.turns.length,
    } : grade(spec, before, final)
    const speech = Math.round(audio.length / 32), turns = live.turns.map(t => [t.source, t.name, t.status])
    console.log(JSON.stringify({ name, i, speech, events, frames: index + 1, paired, sent, dropped,
      latestAnswer, turns, ...trace({ events, speech, turns }), error: error?.message, final: final.destination,
      ...score }))
  } finally {
    ctl.abort()
    sock?.close()
    proc?.stdin.end()
    await Promise.allSettled([live?.settle(), closeApp(proc), ...Object.values(apps).map(app => app.close())])
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
const names = process.argv.slice(2)
if (!names.length || !names.every(name => ['sight', 'report', 'ledger', 'audit', 'rollout'].includes(name))) throw new Error('Expected sight, report, ledger, audit or rollout')
mkdirSync(lab, { recursive: true })
execFileSync('/usr/bin/swiftc', ['-parse-as-library', fileURLToPath(new URL('../office/capture.swift', import.meta.url)),
  '-o', join(lab, 'office-window')])
if (process.env.FLOW_SCENE !== 'sheet' || names.includes('sight')) {
  execFileSync('/usr/bin/swiftc', ['-parse-as-library', fileURLToPath(new URL('./scene.swift', import.meta.url)),
    '-o', join(lab, 'pair-scene')])
}
const pair = Number(process.env.FLOW_PAIR ?? 0)
if (!Number.isInteger(pair) || pair < 0 || pair > 3) throw new Error('Expected FLOW_PAIR from 0 to 3')
for (const name of names) {
  try { await trial(name, pair) }
  catch (error) {
    console.log(JSON.stringify({ name, i: pair, harnessError: error.message.split('\n')[0].slice(0, 200) }))
    process.exitCode = 1
  }
}
