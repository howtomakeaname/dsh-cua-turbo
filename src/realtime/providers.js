import { homedir } from 'node:os'
import { bridgeProvider } from './bridge.js'
import { seedProvider } from './seed.js'
import { privateSetting } from './settings.js'

const providers = new Map([
  ['bridge', bridgeProvider],
  ['seed', seedProvider],
])

// Environment selection replaces the entire file. Do not accidentally reuse
// the last provider's endpoint or model, or fall back to a different service.
export async function resolveProvider(env = process.env, home = homedir()) {
  let config
  if (env.DSH_SKYDIVE_REALTIME_PROVIDER !== undefined) {
    config = { provider: env.DSH_SKYDIVE_REALTIME_PROVIDER, model: env.DSH_SKYDIVE_REALTIME_MODEL,
      endpoint: env.DSH_SKYDIVE_REALTIME_BRIDGE_URL }
  } else {
    const raw = await privateSetting(home, 'skydive-realtime.json')
    if (raw === undefined) return
    try { config = JSON.parse(raw) } catch { throw new Error('Invalid realtime settings JSON') }
  }
  return createProvider(config, env, home)
}

export function createProvider(config, env, home) {
  const create = providers.get(config?.provider)
  if (!create) throw new Error('Choose a registered realtime provider')
  if (Object.keys(config).some(k => !['provider', 'endpoint', 'model'].includes(k)) ||
      (config.endpoint !== undefined && config.provider !== 'bridge') ||
      (config.model !== undefined && (typeof config.model !== 'string' || !/^[\w][\w./:-]{0,127}$/.test(config.model)))) {
    throw new Error('Invalid realtime provider settings')
  }
  return create(config, env, home)
}
