// Loaded into Electron's main process ahead of Megatron (`-r`), so it sees everything the app
// starts or contacts from its first line. Requests and external opens are recorded and blocked;
// programs are recorded and still run. harness.mjs fails a test on anything it didn't expect.
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { Socket } from 'node:net'
import { app, shell } from 'electron'

const LOCAL_PROTOCOLS = new Set(['megatron:', 'file:', 'data:', 'blob:', 'devtools:'])
const observed = { programs: [], requests: [], externalOpens: [] }
globalThis.megatronE2eObserved = observed

for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
  const original = childProcess[name]
  childProcess[name] = function observedProgram(program, ...rest) {
    const options = rest.find(
      (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
    )
    observed.programs.push({
      program: String(program),
      args: Array.isArray(rest[0]) ? rest[0].map(String) : [],
      restrictsPrivateData: options?.env?.MEGATRON_PRIVATE_DATA_DIRECTORY !== undefined
    })
    return original.call(this, program, ...rest)
  }
}
syncBuiltinESMExports()

for (const name of ['openExternal', 'openPath', 'showItemInFolder']) {
  shell[name] = (target) => {
    observed.externalOpens.push({ name, target })
    return Promise.resolve('')
  }
}

app.on('session-created', (session) => {
  session.webRequest.onBeforeRequest(({ url }, respond) => {
    const local = LOCAL_PROTOCOLS.has(new URL(url).protocol)
    if (!local) observed.requests.push(url)
    respond({ cancel: !local })
  })
})

const connect = Socket.prototype.connect
Socket.prototype.connect = function observedConnection(...args) {
  const [target] = Array.isArray(args[0]) ? args[0] : args
  // A named pipe or Unix socket stays on this machine.
  if (typeof target === 'object' && target?.path === undefined)
    observed.requests.push(`${target?.host ?? 'localhost'}:${target?.port}`)
  return connect.apply(this, args)
}
