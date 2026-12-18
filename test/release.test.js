import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { command } from '../src/commands.js'
import { validate } from '../src/run.js'
import { validateVoice } from '../src/voice/session.js'
import { compile } from '../src/workflow.js'
import { name } from '../src/plugin.js'
import { report, score, summarize } from '../bench/online/report.js'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n')

test('package identity, DSH patch and install instructions agree', () => {
  const manifest = JSON.parse(read('package.json'))
  assert.equal(name, 'dsh-cua-turbo')
  assert.equal(manifest.name, name)
  const repo = 'https://github.com/howtomakeaname/' + name
  assert.equal(manifest.repository.url, 'git+' + repo + '.git')
  assert.equal(manifest.homepage, repo + '#readme')
  assert.equal(manifest.bugs.url, repo + '/issues')
  assert.match(read(manifest.dsh.bundle.patch), /id: cua-flow\b/)
  for (const locale of ['zh', 'en']) {
    assert.equal(JSON.parse(read('locale/' + locale + '.json')).meta.title, 'DSH CUA Turbo')
  }
  assert.ok(read(manifest.dsh.bundle.patch).includes('name: ' + name))
  for (const file of ['README.md', 'docs/README.en.md', 'docs/installation.md']) {
    const cli = file === 'docs/installation.md' ? '"$DSH"' : 'dsh'
    const guide = read(file)
    assert.ok(guide.includes(name) && guide.includes('DSH CUA Turbo'))
    assert.doesNotMatch(guide, /尚未发布到 npm|not been published to npm/i)
    assert.doesNotMatch(guide, / add dsh-skydive\b/)
    for (const profile of ['desktop', 'web']) {
      const command = `${cli} plugin --profile ${profile} add ${name}`
      assert.ok(read(file).split('\n').includes(command), `${file} missing ${command}`)
    }
  }
  const install = read('docs/installation.md')
  assert.ok(install.includes('archive="$(npm pack --silent)"'))
  for (const profile of ['desktop', 'web']) {
    assert.ok(install.includes(`"$DSH" plugin --profile ${profile} add "$PWD/$archive"`))
  }
  assert.ok(install.includes('remove ' + name))
  assert.ok(!manifest.files.includes('bench'))
  assert.equal(manifest.publishConfig.registry, 'https://registry.npmjs.org/')
})

test('published benchmark reports recompute from every recorded trial', () => {
  const files = ['online', 'apps', 'long', 'office', 'scenarios'].flatMap(dir =>
    readdirSync(new URL('../bench/' + dir, import.meta.url)).filter(file => file.endsWith('.json')).map(file => dir + '/' + file))
  assert.ok(files.length)
  for (const file of files) {
    const data = JSON.parse(read('bench/' + file))
    for (const row of data.rows) {
      assert.equal(row.success, score(row, row).success)
      assert.equal(row.firstMs === null, row.inputs.length === 0)
      assert.ok(row.firstMs <= row.totalMs)
      if (data.route.suite === 'scenarios') {
        assert.equal(row.correct, row.evidence.correct)
        assert.equal(row.verified, row.evidence.correct)
        assert.ok(row.firstReceiptMs === null ||
          (row.firstMs !== null && row.firstMs <= row.firstReceiptMs && row.firstReceiptMs <= row.totalMs))
        if (row.success) {
          assert.equal(row.evidence.completed, row.evidence.required)
          assert.notEqual(row.evidence.preserved, false)
        }
      }
      if (row.interaction) {
        const { inputMs, saves } = row.interaction
        assert.equal(inputMs.length, row.inputs.length)
        assert.equal(inputMs[0] ?? null, row.firstMs)
        assert.ok(inputMs.every((ms, i) => ms >= (inputMs[i - 1] ?? 0) && ms <= row.totalMs))
        assert.equal(saves.destination + saves.browser, row.attempts)
        if (data.route.tasks.includes('handover') || data.route.tasks.includes('inventory')) {
          assert.equal(row.completed, row.parts.report + row.parts.bookmarks)
        } else {
          assert.equal(saves.browser, 0)
          assert.equal(data.route.recording, 'windows')
        }
        if (row.success) {
          assert.equal(saves.destination, row.parts ? 1 : row.requiredSaves)
          assert.equal(row.completed, row.required)
          assert.ok(row.sourceIntact && row.preserved)
        }
      }
    }
    const log = ['ROUTE ' + JSON.stringify(data.route), ...data.rows.map(row => 'TRIAL ' + JSON.stringify(row))]
    assert.deepEqual(report(log.join('\n')), data)
  }
})

test('the scenario table includes every release attempt and excludes separate focus and candidate runs', () => {
  const docs = read('bench/scenarios/README.md')
  const rows = ['browser', 'office'].flatMap(file => {
    const data = JSON.parse(read('bench/scenarios/' + file + '-result.json'))
    assert.ok(!data.route.activate && data.route.repetitions === 2)
    return data.rows
  })
  const table = docs.split('\n').filter(line => line.startsWith('| ')).slice(2, 7)
  const seconds = ms => (Math.round(ms / 10) / 100).toFixed(2)
  for (const [i, task] of ['tabs', 'todos', 'calc', 'slides', null].entries()) {
    const { builtin, flow } = summarize(rows.filter(r => !task || r.task === task))
    const pair = [builtin, flow]
    const expected = [...pair.map(r => r.successes + '/' + r.trials),
      ...pair.map(r => seconds(r.firstMs.median)), ...pair.map(r => seconds(r.totalMs.median))]
    assert.deepEqual(table[i].split('|').slice(2, -1).map(s => s.trim()), expected)
  }
})

test('both README examples match the paired list trials', () => {
  const rows = JSON.parse(read('bench/scenarios/browser-result.json')).rows.filter(r => r.task === 'todos')
  assert.equal(rows.length, 4)
  assert.ok(rows.every(r => r.success && r.inputs.length === 10))
  const stats = summarize(rows)
  for (const file of ['README.md', 'docs/README.en.md']) {
    const table = read(file).split('\n').filter(line => line.startsWith('| ')).slice(2, 5)
    for (const group of ['builtin', 'flow']) {
      const col = group === 'flow' ? 3 : 2
      const numbers = table.map(line => Number(line.split('|')[col].match(/[0-9.]+/)[0]))
      assert.deepEqual(numbers, [
        ...[1, 2].map(pair => rows.find(r => r.group === group && r.pair === pair).tools.length),
        Math.round(stats[group].totalMs.median / 10) / 100,
      ])
    }
  }
})

test('recorded scores distinguish dispatch, acknowledgment, observation and interrupted sessions', () => {
  const complete = JSON.parse(read('bench/long/recorded-result.json'))
  const events = read('bench/long/recorded-interruption.jsonl').trim().split('\n').map(line => JSON.parse(line))
  const { route, startPair } = events[0]
  const partial = events.slice(1, -1).map(e => e.trial)
  assert.deepEqual(events.at(-1), { interruption: 'locked', nextPair: startPair + 1 })
  assert.ok(partial.some(row => row.interruption === 'locked' && !row.success))
  assert.ok(partial.every(row => row.pair === startPair))
  assert.throws(() => report(['ROUTE ' + JSON.stringify(route),
    ...partial.map(row => 'TRIAL ' + JSON.stringify(row))].join('\n')), /Incomplete run/)
  for (const row of [...complete.rows, ...partial]) {
    const { hitMs, firstAckMs, previousSampleMs, keys, maxGapMs } = row.recording
    assert.equal(row.success, score(row, row).success)
    assert.equal(row.startScore, 0)
    assert.ok(keys <= row.inputs.length && row.inputs.every(input => input === 'pressKey'))
    assert.ok(row.firstMs <= firstAckMs && firstAckMs <= row.totalMs)
    assert.equal(row.score, row.evidence.score)
    assert.equal(hitMs !== null, row.score >= 100)
    if (hitMs === null) assert.equal(previousSampleMs, null)
    else {
      assert.ok(firstAckMs <= hitMs && hitMs <= row.totalMs)
      assert.ok(previousSampleMs < hitMs && hitMs - previousSampleMs <= maxGapMs)
    }
  }
})

test('multiline examples and individual command samples match the public grammar', () => {
  const docs = ['README.md', ...JSON.parse(read('package.json')).files.filter(f => f.startsWith('docs/') && f.endsWith('.md'))]
  const covered = new Set()
  for (const path of docs) {
    for (const [, body] of read(path).matchAll(/^```json\n([\s\S]*?)\n```$/gm)) {
      const args = JSON.parse(body)
      assert.doesNotThrow(() => {
        if (args.op === 'voice') validateVoice(args)
        else validate(compile(args))
      }, path + ' ' + body)
      covered.add(args.op)
    }
  }
  for (const op of ['windows', 'observe', 'watch', 'act', 'apply', 'task', 'history', 'voice']) {
    assert.ok(covered.has(op), 'Missing example for ' + op)
  }
  const samples = read('docs/reference.md').match(/^```text\n([\s\S]*?)\n```$/m)
  assert.ok(samples)
  for (const line of samples[1].split('\n')) assert.doesNotThrow(() => command(line), line)
})
