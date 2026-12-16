import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createDriver, driverDispatch } from '../src/dsh.js'

test('only the current agent and its live driver can use a nested transport', async () => {
  for (const name of ['cua', 'cua_run_code']) {
    const agent = {}, exec = { agent, name }
    const later = Promise.withResolvers()
    let delayed
    const ctx = { tools: {
      get: tool => name === tool,
      async execute({ calls }) {
        await tick()
        assert.equal(calls[0].name, name)
        assert.ok(driverDispatch(exec))
        assert.equal(driverDispatch({ agent: {}, name }), false)
        assert.equal(driverDispatch({ agent, name: 'cua_run_code' }), name === 'cua_run_code')
        delayed = later.promise.then(() => driverDispatch(exec))
        return { additionalContexts: [], results: [{ result: { value: { logs: ['{}'] } } }] }
      },
    } }
    const job = createDriver(ctx, { agent }).call('getState', {}, new AbortController().signal)
    assert.equal(driverDispatch(exec), false)
    await job
    later.resolve()
    assert.equal(await delayed, false)
    assert.equal(driverDispatch(exec), false)
  }
})
