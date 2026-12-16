// Additional DSH integration run for a temporary profile, separate from Desktop.
import { readFile, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createDriver } from '../../src/dsh.js'
import { metrics } from '../../src/run.js'
import { windowDriver } from '../../src/realtime/window.js'
import { online } from './online.js'
import { evidence, score } from './score.js'

export async function isolated(ctx, agent, app) {
  const base = createDriver(ctx, { agent, deferContext() {} })
  const dir = dirname(app)
  const logs = (await readdir(dir)).filter(n => /^input-\d+\.log$/.test(n))
  if (logs.length !== 1) throw new Error('Missing isolated fixture record')
  async function fixture(_, signal) {
    const { windows } = await base.connect({ op: 'windows', app }, signal, metrics())
    const visible = windows.filter(w => w.title === 'SkyDive Realtime Lab' && w.isOnScreen && w.appName === 'FlowBench')
    if (visible.length !== 1) throw new Error('Wrong test window')
    const target = { app, windowId: visible[0].windowId, mode: 'background' }
    const driver = windowDriver(base, (ref, s) => ctx.get('attachments').readImage(ref, s))
    await driver.selectWindow(target, signal, metrics())
    return { target, driver }
  }
  try {
    for (const name of [process.env.FLOW_EARLY_NAV === '1' ? 'early-local' : 'early', 'silent', 'blue']) {
      const result = await online(null, name, fixture)
      console.log('SEED_TRIAL', JSON.stringify(result))
      const log = await readFile(join(dir, logs[0]), 'utf8')
      console.log('SEED_SCORE', JSON.stringify(score(evidence(result, log))))
    }
  } finally {
    console.log('FIXTURE_LOG', await readFile(join(dir, logs[0]), 'utf8'))
  }
}
