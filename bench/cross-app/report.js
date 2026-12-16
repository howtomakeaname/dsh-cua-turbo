import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { report } from '../online/report.js'
import { pairedTiming } from '../office/pairs.js'

function timing(rows, key) {
  const values = rows
    .map((row) => row[key])
    .filter(Number.isFinite)
    .sort((a, b) => a - b)
  const n = values.length
  return { n, median: n ? (values[(n - 1) >> 1] + values[n >> 1]) / 2 : null }
}

// Preserve all failures. The first acknowledgement measures responsiveness,
// not a correct action. Only strict pairs contribute to completion speed.
export function comparison(log) {
  const { route, all, rows } = report(log)
  assert.equal(route.suite, 'cross-app')
  assert.deepEqual([...route.groups].sort(), ['builtin', 'flow'])
  const arms = {}
  for (const group of route.groups) {
    const data = rows.filter((row) => row.group === group)
    const saved = data.filter((row) => row.correct && !row.mistakes && !row.interruption && row.adherent)
    const { trials, successes, falseDone, disk, tools, models, firstMs, totalMs } = all[group]
    arms[group] = {
      trials,
      successes,
      falseDone,
      ...disk,
      tools,
      models,
      firstMs,
      firstReceiptMs: timing(data, 'firstReceiptMs'),
      allStopsMs: totalMs,
      strictCompletionMs: timing(
        data.filter((row) => row.success),
        'totalMs',
      ),
      lastCorrectSaveMs: timing(saved, 'lastSaveMs'),
      withDeniedOperations: data.filter((row) => row.denied.length).length,
      withBatches: data.filter((row) => row.ops.includes('batch')).length,
    }
  }
  function matched(key, accept) {
    return pairedTiming(
      rows.map((row) => ({ ...row, success: accept(row) && row[key] > 0 })),
      'builtin',
      'flow',
      key,
    )
  }
  return {
    route,
    arms,
    firstInput: matched('firstMs', (row) => !row.interruption),
    firstReceipt: matched('firstReceiptMs', (row) => !row.interruption),
    saved: matched('lastSaveMs', (row) => row.correct && !row.mistakes && !row.interruption && row.adherent),
    completion: pairedTiming(rows),
    rows,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(comparison(readFileSync(0, 'utf8')), null, 2))
}
