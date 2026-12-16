import assert from 'node:assert/strict'
import test from 'node:test'
import { childEnvironment } from '../src/environment.js'

test('child processes do not inherit provider credentials or mutate the parent', () => {
  const settings = { PATH: '/bin', DSH_SKYDIVE_FAST_LOOKUP: '1' }
  const parent = { ...settings, DSH_SKYDIVE_SEED_API_KEY: 'a', DSH_SKYDIVE_OTHER_TOKEN: 'b',
    DSH_SKYDIVE_CLIENT_SECRET: 'c', DSH_SKYDIVE_CUSTOM_CREDENTIALS_FILE: 'd' }
  assert.deepEqual(childEnvironment(parent), settings)
  assert.equal(parent.DSH_SKYDIVE_SEED_API_KEY, 'a')
})
