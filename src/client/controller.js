import { childEnvironment } from '../environment.js'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { startBackend } from './backend.js'
import { outcome, timeline } from './receipt.js'

const execute = promisify(execFile)
const browsers = new Set(['Google Chrome', 'Safari', 'Firefox', 'Microsoft Edge', 'Arc', 'Brave Browser'])
const aliases = new Map(Object.entries({
  chrome: 'Google Chrome', 谷歌浏览器: 'Google Chrome', edge: 'Microsoft Edge', 火狐: 'Firefox',
  计算器: 'Calculator', 文本编辑: 'TextEdit', 备忘录: 'Notes', 日历: 'Calendar', 飞书: 'Lark',
}))

const spokenKey = name => name.toLowerCase().replace(/\s+/gu, '')

// Build a local, exact index before audio starts. Ambiguous names cannot
// be resolved by directory order or by a model suggestion.
export function applicationIndex(entries) {
  const index = new Map()
  const add = (key, entry) => {
    if (index.has(key) && index.get(key)?.path !== entry?.path) index.set(key, null)
    else index.set(key, entry)
  }
  for (const entry of entries) add(spokenKey(entry.name), entry)
  for (const [alias, name] of aliases) {
    const target = index.get(spokenKey(name))
    if (target) add(spokenKey(alias), target)
  }
  return name => index.get(spokenKey(name)) ?? undefined
}

async function applications() {
  const apps = []
  for (const root of ['/System/Applications', '/Applications']) {
    const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.endsWith('.app')) continue
      const name = entry.name.slice(0, -4)
      apps.push({ name, path: join(root, entry.name) })
    }
  }
  return applicationIndex(apps)
}

export function launcher() {
  let resolve
  const installed = applications().then(find => { resolve = find; return find })
  async function open(app, query, signal) {
    const found = (await installed)(app)
    if (!found || (query && !browsers.has(found.name))) throw new Error('Unknown application')
    // The only URL we can pass to an application is built here, never
    // supplied by a tool, a web page or a model response.
    const args = ['-a', found.path]
    if (query) args.push('https://www.google.com/search?q=' + encodeURIComponent(query))
    signal.throwIfAborted()
    await execute('/usr/bin/open', args, { env: childEnvironment(), signal, timeout: 5000 })
  }
  open.resolveApp = name => resolve?.(name)?.name
  return open
}

// Honor explicit small result counts even if a search provider ignores them.
// This only limits presentation and never triggers a search or other action.
export function resultCount(transcript = '') {
  const spoken = transcript.match(/(?<![\d十百])([一二两三四五六七八九十]|10|[1-9])\s*(?:篇|条|个|份|张|本|则|家|款)/u)?.[1]
  if (spoken) return Number(spoken) || '零一二三四五六七八九十'.indexOf(spoken.replace('两', '二'))
  const english = /\b(one|two|three|four|five|six|seven|eight|nine|ten|10|[1-9])\s+(?:links?|articles?|sources?|results?|examples?)\b/i.exec(transcript)?.[1]
  return english ? Number(english) || 'zero one two three four five six seven eight nine ten'.split(' ').indexOf(english.toLowerCase()) : 3
}

export function draft(sources, count = 3) {
  const entries = new Map()
  for (const { title, url } of sources) {
    if (typeof url !== 'string' || url.length > 600 || !URL.canParse(url)) continue
    const link = new URL(url)
    if (link.protocol !== 'https:' || link.username || link.password || !link.hostname.includes('.')) continue
    if (!entries.has(link.href)) entries.set(link.href, String(title ?? link.hostname)
      .replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 100))
    if (entries.size === count) break
  }
  return [...entries].map(([url, title]) => title + '\n' + url).join('\n\n')
}

// Runs before voice capture. Warming DSH does not start a turn, ask the
// model anything or grant access to a window.
export function createDesktop(notify, lifetime, {
  start = signal => startBackend(signal, undefined, true), open = launcher(),
} = {}) {
  let active, question, backend
  function warm() {
    backend = start(lifetime).catch(() => null)
    return backend
  }
  warm()
  function cancel() {
    active?.abort()
    question?.finish(false)
  }
  lifetime.addEventListener('abort', cancel, { once: true })
  async function run(args, parent, stats) {
    const { kind, transcript, query, opened } = args
    const app = args.app || opened
    cancel()
    const local = active = new AbortController()
    const signal = AbortSignal.any([lifetime, parent, local.signal, AbortSignal.timeout(90000)])
    const start = performance.now()
    const update = event => {
      if (active === local && !lifetime.aborted) notify(event)
    }
    const progress = task => update(task.startsWith('DSH 回执') ? { task, activity: task } : { task })
    const approve = async (text, choices) => {
      signal.throwIfAborted()
      if (text.length > 3500) return false
      return new Promise(resolve => {
        const id = randomUUID()
        const deny = () => finish(false)
        function finish(ok) {
          signal.removeEventListener('abort', deny)
          question = undefined
          update({ dismiss: id })
          resolve(ok)
        }
        question = { id, finish, choices }
        signal.addEventListener('abort', deny, { once: true })
        update({ approval: id, detail: text, ...(choices && { choices: JSON.stringify(choices) }) })
      })
    }
    async function request(type, text) {
      const worker = await backend
      signal.throwIfAborted()
      if (!worker) {
        warm()
        throw new Error('DSH not connected')
      }
      return worker.run(type, text, signal, approve, progress)
    }
    async function launch(search) {
      await open(app, search, signal)
      signal.throwIfAborted()
      stats.firstInputMs ??= performance.now() - start
      stats.dispatched++
    }
    let result, status, feedback, activity
    update({ task: '正在准备任务', result: '', running: 'yes' })
    try {
      signal.throwIfAborted()
      if (args.review) {
        if (!['task', 'window'].includes(kind) || !transcript ||
            !await approve('语音中包含限制条件。确认按以下完整要求执行？\n' + transcript)) {
          update({ task: '未确认 · 未操作' })
          return { status: 'interrupted' }
        }
        signal.throwIfAborted()
      }
      if (kind === 'open') {
        await launch()
        status = 'dispatched'
        result = '已向系统请求打开 ' + app
      } else if (kind === 'search') {
        progress('正在检索公开网页')
        const [browser, search] = await Promise.allSettled([
          app ? launch(query) : undefined, request('search', query),
        ])
        signal.throwIfAborted()
        const links = search.status === 'fulfilled' && draft(search.value, resultCount(transcript))
        if (!links) {
          result = app && browser.status === 'fulfilled' ? '已请求浏览器搜索，未获取链接。' : '未获取链接，请检查 DSH 搜索服务。'
          status = 'unavailable'
        } else {
          result = (browser.status === 'rejected' ? '未能打开指定浏览器。\n' : '') + links
          status = 'prepared'
        }
      } else {
        update({ task: '正在交给 DSH', activity: '等待 DSH 调用电脑工具' })
        const goal = opened ? '已请求打开 ' + opened + '，请继续未完成部分。\n' + transcript : transcript
        const receipt = kind === 'window'
          ? await request('window', { app, goal: transcript })
          : await request('task', goal)
        const { summary, answer, timing } = receipt
        status = summary ? outcome(summary) : 'no-call'
        const count = summary?.inputs ?? 0
        stats.dispatched = (stats.dispatched ?? 0) + count
        activity = 'DSH 窗口回执 ' + (summary?.calls ?? 0) + ' 次，输入 ' + count + ' 次'
        feedback = status === 'matched' && summary.verified === true ? activity + '，已核对完整搜索词' : activity
        if (summary?.stopped) feedback += summary.stopped === 'budget' ? '，已到调用上限，核对后再继续' : '，任务超时，请核对已执行的操作'
        result = [feedback, timeline(timing, count), answer && (count ? 'DSH 回复' : 'DSH 回复（没有输入回执）') + '\n' + answer].filter(Boolean).join('\n')
      }
      signal.throwIfAborted()
      const titles = { prepared: '检索草稿 · 尚未发送', 'no-call': 'DSH 没有调用电脑工具',
        'select-window': '还未选定窗口', 'no-input': '未派发输入', observed: '仅读取了窗口',
        dispatched: '已派发 · 请核对结果', matched: '已匹配窗口回执', unverified: '操作结果未确认' }
      const task = titles[status] ?? '未完成'
      update({ result, task, activity: activity ?? (kind === 'open' ? result : task) })
      // Do not forward the desktop transcript, links or tool output to the voice provider.
      return { status, tree: status === 'prepared' ? '草稿已显示，未发送' : feedback }
    } catch {
      update({ task: signal.aborted ? '已停止' : '未完成', activity: '未收到最终回执 · 请核对界面', result: signal.aborted ? '' :
        '请检查应用名、DSH 登录和电脑操作权限。未自动重试。' })
      return { status: signal.aborted ? 'interrupted' : 'unavailable' }
    } finally {
      update({ running: 'no' })
      if (active === local) active = undefined
    }
  }
  function handle(msg) {
    if (msg.event === 'approval') {
      if (question && msg.id === question.id) {
        if (!question.choices) question.finish(msg.allow === 'yes')
        else question.finish(msg.allow === 'yes' && /^\d+$/.test(msg.choice) ? Number(msg.choice) : false)
      }
    } else if (msg.event === 'cancel') cancel()
    else if (msg.event === 'task' && typeof msg.text === 'string' && msg.text.trim() && msg.text.length <= 2000) {
      void run({ kind: 'task', transcript: msg.text.trim() }, lifetime, {})
    } else return false
    return true
  }
  async function follow(request, signal) {
    const worker = await backend
    signal.throwIfAborted()
    return worker?.run('continuation', request, signal)
  }
  return { run, handle, follow, resolveApp: open.resolveApp }
}
