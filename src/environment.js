// Keep provider credentials in the process that opens the voice connection.
// Desktop tools, compilers and the UI only need non-secret settings.
export function childEnvironment(source = process.env) {
  const env = { ...source }
  for (const name of Object.keys(env)) {
    if (/^DSH_SKYDIVE_.*(?:KEY|TOKEN|SECRET|CREDENTIAL|PASSWORD)/i.test(name)) delete env[name]
  }
  return env
}
