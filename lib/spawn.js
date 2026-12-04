const fs = require('fs')
const tty = require('tty')
const process = require('process')
const { spawn, spawnSync } = require('child_process')
const { isWindows } = require('which-runtime')
const lookup = require('bare-which')
const { TAIL, PROBE } = require('./constants.js')

const resolved = new Map()

const STDIN = 0
const STDOUT = 1

function environ(extra = {}) {
  return { ...process.env, ...extra }
}

function quote(arg) {
  if (!isWindows) return arg
  if (!/[\s^&|<>()"]/.test(arg)) return arg
  return '"' + arg.replace(/"/g, '\\"') + '"'
}

function run(command, args, opts = {}) {
  const { cwd, inherit = true, onOutput, raw = false, env, label = command, shelled = false } = opts
  const quoting = isWindows && raw === false

  return new Promise((resolve, reject) => {
    const child = spawn(quoting ? quote(command) : command, quoting ? args.map(quote) : args, {
      cwd,
      env,
      stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
      shell: shelled || quoting
    })

    let tail = ''

    if (inherit === false) {
      const keep = (data) => {
        const text = data.toString()
        tail = (tail + text).slice(-TAIL)
        if (onOutput) onOutput(text)
      }
      child.stdout.on('data', keep)
      child.stderr.on('data', keep)
    }

    child.once('error', reject)

    child.once('exit', (code, signal) => {
      if (code === 0) return resolve()
      const why = signal ? `signal ${signal}` : `code ${code}`
      const detail = tail.trim()
      reject(new Error(`${label} exited with ${why}${detail ? '\n\n' + detail : ''}`))
    })
  })
}

function shell(command, opts = {}) {
  if (isWindows) return run(command, [], { ...opts, raw: true, shelled: true, label: command })

  return run('sh', ['-c', command], { ...opts, raw: true, label: command })
}

function output(command, args, opts = {}) {
  const { cwd, timeout = PROBE } = opts

  return new Promise((resolve) => {
    const child = spawn(quote(command), args.map(quote), {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: isWindows
    })

    let stdout = ''

    child.stdout.on('data', (data) => (stdout += data.toString()))
    child.stderr.on('data', () => {})

    const done = (status) => {
      clearTimeout(timer)
      resolve({ status, stdout })
    }

    const timer = setTimeout(() => {
      child.kill()
      done(null)
    }, timeout)

    child.once('error', () => done(null))
    child.once('exit', (code) => done(code))
  })
}

function capture(command, args, opts = {}) {
  const res = spawnSync(quote(command), args.map(quote), {
    cwd: opts.cwd,
    encoding: 'utf8',
    shell: isWindows
  })

  const stdout = typeof res.stdout === 'string' ? res.stdout : (res.stdout?.toString() ?? '')
  return { status: res.status, error: res.error, stdout }
}

function which(name) {
  if (resolved.has(name)) return resolved.get(name)
  const hit = lookup.sync(name, { nothrow: true })
  if (hit !== null) resolved.set(name, hit) // a miss is not kept: a tool can be installed while we run
  return hit
}

function need(name, why) {
  const hit = which(name)
  if (hit === null) throw new Error(`${name} is not on PATH — ${why}`)
  return hit
}

function terminal(input = STDIN, output = STDOUT) {
  try {
    return tty.isatty(input) && tty.isatty(output)
  } catch {
    return false
  }
}

function ask(question, input = null, output = STDOUT) {
  fs.writeSync(output, question + ' [y/N] ')

  const typed = input === null ? asked() : read(input)

  return typed === null ? null : /^\s*y/i.test(typed)
}

function asked() {
  if (terminal() === false) return read(STDIN)

  let fd = null

  try {
    fd = fs.openSync(isWindows ? 'CONIN$' : '/dev/tty', 'r')
  } catch {
    return read(STDIN)
  }

  try {
    return read(fd)
  } finally {
    fs.closeSync(fd)
  }
}

function read(fd) {
  const buffer = Buffer.alloc(8)

  try {
    const got = fs.readSync(fd, buffer, 0, buffer.byteLength, -1)

    return got === 0 ? null : buffer.subarray(0, got).toString()
  } catch {
    return null
  }
}

module.exports = { environ, run, shell, output, capture, which, need, terminal, ask }
