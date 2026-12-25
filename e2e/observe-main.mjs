// Loaded into Electron's main process ahead of Megatron (`-r`), so it sees everything the app
// starts or contacts from its first line. Requests, external opens and sign-in terminals are recorded
// and blocked; other programs are recorded and still run. harness.mjs fails a test on anything it didn't expect.
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { readFileSync, rmSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { Socket } from 'node:net'
import { app, shell } from 'electron'

const LOCAL_PROTOCOLS = new Set(['megatron:', 'file:', 'data:', 'blob:', 'devtools:'])
const observed = { programs: [], requests: [], externalOpens: [], terminals: [] }
globalThis.megatronE2eObserved = observed

const decodePowershell = (encoded) => Buffer.from(encoded, 'base64').toString('utf16le')

// The script a sign-in terminal would run (src/main/mcp-login.ts), or null for any other program.
function terminalScript(program, args) {
  if (program === '/usr/bin/open' && args[1] === 'Terminal') {
    const script = readFileSync(args[2], 'utf8')
    // The script deletes itself when Terminal runs it.
    rmSync(args[2])
    return script
  }
  if (!/powershell\.exe$/i.test(program) || !args.includes('-EncodedCommand')) return null
  const launch = decodePowershell(args[args.indexOf('-EncodedCommand') + 1])
  const inner = /^Start-Process .*'-EncodedCommand', '([^']+)'/.exec(launch)
  return inner === null ? null : decodePowershell(inner[1])
}

function launchedTerminal() {
  const child = Object.assign(new EventEmitter(), { unref: () => {} })
  setImmediate(() => child.emit('exit', 0))
  return child
}

for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
  const original = childProcess[name]
  childProcess[name] = function observedProgram(program, ...rest) {
    const options = rest.find(
      (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
    )
    const args = Array.isArray(rest[0]) ? rest[0].map(String) : []
    const terminal = name === 'spawn' ? terminalScript(String(program), args) : null
    if (terminal !== null) {
      observed.terminals.push(terminal)
      return launchedTerminal()
    }
    observed.programs.push({
      program: String(program),
      args,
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
  const [target, host] = Array.isArray(args[0]) ? args[0] : args
  // connect(options), or connect(port, host) where Node also takes the port as text.
  const { path, ...address } =
    typeof target === 'object'
      ? { ...target }
      : Number(target) >= 0
        ? { port: target, host: typeof host === 'string' ? host : undefined }
        : { path: target }
  // A named pipe or Unix socket stays on this machine.
  if (path === undefined) observed.requests.push(`${address.host ?? 'localhost'}:${address.port}`)
  return connect.apply(this, args)
}
