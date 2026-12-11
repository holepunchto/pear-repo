const fs = require('fs')
const os = require('os')
const path = require('path')
const process = require('process')
const ReadyResource = require('ready-resource')
const Corestore = require('corestore')
const Hyperswarm = require('hyperswarm')
const Hyperdrive = require('hyperdrive')
const { Remote } = require('gip-remote')
const plink = require('pear-link')
const pearBuild = require('pear-build')
const Opstream = require('pear-opstream')
const z32 = require('z32')
const crypto = require('crypto')
const Versions = require('./lib/versions.js')
const Updater = require('./lib/updater.js')
const Place = require('./lib/place.js')
const errors = require('./lib/errors.js')
const { environ, run, shell, which, need, terminal, ask } = require('./lib/spawn.js')
const {
  GC,
  LABEL,
  GIT,
  PEAR,
  PROTOCOL,
  SEMVER,
  NPM_PEAR,
  GIP_NPM_GIT,
  NPMRC,
  HOSTS,
  HOST_TOOLS,
  DRIVE
} = require('./lib/constants.js')

const { describe, remedy, advice, gipMissing, npmrc: npmrcNeeds, npmrcMissing } = errors
const {
  ERR_INVALID_INPUT,
  ERR_INVALID_LINK,
  ERR_INVALID_CONFIG,
  ERR_INVALID_PROJECT_DIR,
  ERR_NOT_FOUND,
  ERR_OPERATION_FAILED,
  ERR_DECLINED,
  ERR_UNSATISFIED,
  ERR_STEP_MISSING,
  ERR_STEP_REENTERED
} = errors

const LINK = GIT + PEAR

function current() {
  return os.platform() + '-' + os.arch()
}

function assertHost(host) {
  if (HOSTS[host]) return host

  throw ERR_INVALID_INPUT(
    `Unsupported host: ${host}\nKnown hosts: ${Object.keys(HOSTS).join(', ')}`,
    { host, hosts: Object.keys(HOSTS) }
  )
}

function isLink(source) {
  return typeof source === 'string' && source.startsWith(LINK)
}

function commanded(name, value, label) {
  if (value === undefined || value === null || value === false) return false
  if (typeof value === 'string' && value.trim() !== '') return value.trim()

  const where = label ? `${label}.lifecycle.${name}` : `lifecycle.${name}`

  throw ERR_INVALID_CONFIG(
    `${where} is ${typeof value}, and ${name} is a command: a shell line, or false for none.\n` +
      'A function belongs on a step — resolve, make or release.',
    { field: where, step: name, type: typeof value }
  )
}

function nodes(bootstrap) {
  if (typeof bootstrap === 'string') return bootstrap

  return bootstrap.map(({ host, port }) => `${host}:${port}`).join(',')
}

function isDrive(source) {
  return typeof source === 'string' && parse('app', source, { host: false }).scheme === 'drive'
}

function parseLink(spec) {
  const text = spec.trim().replace(NPM_PEAR, LINK)
  const git = text.startsWith(GIT)
  const parsed = plink.parse(git ? text.slice(GIT.length) : text)
  const hash = decodeURIComponent(parsed.hash.slice(1))
  const semver = SEMVER.test(hash) ? hash.slice('semver:'.length) : null
  const { key, fork, length } = parsed.drive

  return {
    git,
    address:
      (git ? GIT : '') +
      plink.serialize({ protocol: PROTOCOL, drive: parsed.drive, pathname: parsed.pathname }),
    key,
    pathname: parsed.pathname,
    semver,
    ref: semver === null && hash !== '' ? hash : null,
    pin: length === null ? null : `${fork}.${length}`
  }
}

function parse(name, spec, opts = {}) {
  const text = (typeof spec === 'string' ? spec.trim() : '').replace(NPM_PEAR, LINK)
  const { host = HOST_TOOLS.has(name), label = LABEL } = opts

  if (text === '') {
    throw ERR_INVALID_CONFIG(`${label}["${name}"] must be a version range, a link, npm: or host:`, {
      label,
      name
    })
  }

  const entry = {
    scheme: null,
    name,
    tool: name,
    address: null,
    key: null,
    range: null,
    ref: null,
    pin: null
  }

  if (text.startsWith(PEAR) || text.startsWith(LINK)) {
    let link

    try {
      link = parseLink(text)
    } catch (err) {
      throw ERR_INVALID_LINK(
        `${label}["${name}"] is ${text}, which pear cannot read as a link: ${err.message}`,
        { label, name, spec: text, reason: err.message }
      )
    }

    return {
      ...entry,
      scheme: link.git ? 'repo' : 'drive',
      address: link.address,
      key: link.key,
      range: link.semver,
      ref: link.git ? link.ref : null,
      pin: link.pin
    }
  }

  const at = text.indexOf('#')
  const bare = at === -1 ? text : text.slice(0, at)
  const hash = at === -1 ? '' : text.slice(at + 1)
  const range = SEMVER.test(hash) ? hash.slice('semver:'.length) : null

  if (bare.startsWith('npm:')) {
    const named = bare.slice('npm:'.length).trim()
    return { ...entry, scheme: 'npm', tool: named === '' ? name : named, range }
  }

  if (bare.startsWith('host:')) {
    const after = bare.slice('host:'.length).trim()

    if (after !== '' && range === null && Versions.isRange(after)) {
      return { ...entry, scheme: 'host', range: after }
    }

    if (after !== '') {
      throw ERR_INVALID_LINK(
        `${label}["${name}"] is ${text}, which pear cannot read as a link: host: takes no name, only a range`,
        { label, name, spec: text, reason: 'host: takes no name, only a range' }
      )
    }

    return { ...entry, scheme: 'host', range }
  }

  if (host) return { ...entry, scheme: 'host', range: text }
  if (Versions.isRange(text)) return { ...entry, scheme: 'npm', range: text }

  return { ...entry, scheme: 'foreign', address: text }
}

function linked(entry) {
  return entry.scheme === 'drive' || entry.scheme === 'repo'
}

function declared(name, spec, opts = {}) {
  const { label = LABEL } = opts
  const entry = parse(name, spec, { label })

  if (entry.scheme === 'foreign') {
    throw ERR_INVALID_CONFIG(
      `${label}["${name}"] is "${entry.address}", which only npm can resolve — it must be a version range, a link, npm: or host:`,
      { label, name, address: entry.address }
    )
  }

  return entry
}

function entryFor(name, spec) {
  if (typeof spec !== 'string' || spec.trim() === '') return null

  try {
    return parse(name, spec, { host: false })
  } catch {
    return null // unreadable is npm's answer, the same as foreign
  }
}

function isPear(spec) {
  const entry = entryFor('dependency', spec)
  return entry !== null && linked(entry)
}

function survey(manifest) {
  const deps = { ...(manifest.dependencies || {}) }
  const pear = []
  const unmet = []

  for (const name of Object.keys(deps)) {
    const spec = deps[name]
    const entry = entryFor(name, spec)

    if (entry !== null && linked(entry)) pear.push({ name, spec, entry })
    else unmet.push({ name, spec, entry })
  }

  return { pear, unmet, total: pear.length + unmet.length }
}

async function plan(manifest, opts = {}) {
  const { read } = opts

  if (typeof read !== 'function') {
    throw new Error('plan() needs a read(name, spec) to fetch a manifest with')
  }

  const top = survey(manifest)

  if (top.unmet.length > 0) {
    return { pure: false, unmet: top.unmet, pear: top.pear, layout: null, nested: [] }
  }

  const layout = new Map()
  const nested = []
  const seen = new Set()
  const queue = top.pear.map((dep) => ({ ...dep, parent: null, path: [] }))
  const unmet = []

  while (queue.length > 0) {
    const dep = queue.shift()

    if (dep.path.includes(dep.spec)) continue

    const found = await read(dep.name, dep.spec)

    if (found === null || found === undefined) {
      unmet.push({ name: dep.name, spec: dep.spec, reason: 'could not be read' })
      continue
    }

    const id = found.id || found.version || dep.spec
    const key = `${dep.name}@${id}`
    const placed = layout.get(dep.name)

    if (placed === undefined) {
      layout.set(dep.name, { name: dep.name, spec: dep.spec, id, under: null })
    } else if (placed.id !== id) {
      nested.push({ name: dep.name, spec: dep.spec, id, under: dep.parent })
    }

    if (seen.has(key)) continue
    seen.add(key)

    const below = survey(found)

    for (const next of below.unmet) unmet.push({ ...next, under: dep.name })
    for (const next of below.pear) {
      queue.push({ ...next, parent: dep.name, path: [...dep.path, dep.spec] })
    }
  }

  return {
    pure: unmet.length === 0,
    unmet,
    pear: top.pear,
    layout: unmet.length === 0 ? [...layout.values()] : null,
    nested
  }
}

function token() {
  return crypto.randomBytes(16).toString('hex')
}

function real(dir) {
  try {
    return fs.realpathSync(path.resolve(dir))
  } catch {
    return path.resolve(dir)
  }
}

function stepping(name, root) {
  return { PEAR_REPO_STEP: name, PEAR_REPO_STEP_ROOT: real(root) }
}

function reentry(name, root) {
  const at = process.env.PEAR_REPO_STEP_ROOT

  if (process.env.PEAR_REPO_STEP !== name) return false
  if (typeof at !== 'string' || at === '') return false

  return real(at) === real(root)
}

function noop() {}

module.exports = class Repo extends ReadyResource {
  static Updater = Updater
  static Error = errors

  static HOSTS = HOSTS
  static current = current
  static assertHost = assertHost

  static reentered = reentry

  static parse = parse
  static declared = declared
  static linked = linked
  static isPear = isPear
  static isLink = isLink
  static matches = Versions.matches
  static fits = Versions.fits

  static describe = describe
  static remedy = remedy
  static advice = advice

  static survey = survey
  static plan = plan

  static terminal = terminal
  static prompt = ask

  constructor(opts = {}) {
    super()

    if ((!opts.store && opts.swarm) || (opts.store && !opts.swarm)) {
      throw new Error('must pass store if passing swarm and vice versa')
    }

    this.opts = opts
    this.root = path.resolve(opts.root || '.')
    this.dir = opts.dir || path.join(GC, token(), 'pear-repo')
    this.confirm = opts.confirm !== false
    this._ask = typeof opts.ask === 'function' ? opts.ask : null
    this.store = opts.store || null
    this.swarm = opts.swarm || null
    this.bootstrap = opts.bootstrap
    this._storage = opts.storage || null
    this._home = opts.home || null
    this.versions = new Versions({
      drive: (key, address) => this._driveVersion(key, address),
      storage: this._storage
    })

    this._toolchain = opts.toolchain || {}
    this._lifecycle = opts.lifecycle || {}
    this._hosts =
      Array.isArray(opts.hosts) && opts.hosts.length > 0 ? opts.hosts.map(assertHost) : null
    this._met = commanded('resolveMet', this._lifecycle.resolveMet, this._label)
    this._unmet = commanded('resolveUnmet', this._lifecycle.resolveUnmet, this._label)
    this._inherit = opts.inherit === true
    this._out = opts.out || 'out'
    this._label = opts.label || null
    this._invocation = opts.invocation || null
    this._toolLabel = opts.label ? `${opts.label}.${LABEL}` : LABEL
    this._drives = null
    this._remotes = null
    this._resolver = typeof opts.resolve === 'function' ? opts.resolve : null

    const release = opts.release || {}

    this._prepare = release.prepare || null
    this._passConfig = release.config || null
    this._to = release.to || null

    this.ready().catch(noop)
  }

  async _close() {
    if (this._drives !== null) {
      for (const drive of this._drives.values()) {
        try {
          await drive.close()
        } catch {
          // Going away regardless.
        }
      }
      this._drives = null
    }

    if (this._remotes !== null) {
      for (const remote of this._remotes.values()) {
        try {
          await remote.close()
        } catch {
          // Going away regardless.
        }
      }
      this._remotes = null
    }

    if (!this.opts.swarm && this.swarm !== null) await this.swarm.destroy()
    if (!this.opts.store && this.store !== null) await this.store.close()

    if (!this.opts.dir) {
      try {
        fs.rmSync(path.dirname(this.dir), { recursive: true, force: true })
      } catch {
        // gc owns this directory either way.
      }
    }
  }

  resolve(opts = {}) {
    return this._stream((push) => this._resolve(this.root, opts, push))
  }

  release(opts = {}) {
    return this._stream((push) => this._release(this.root, opts, push))
  }

  make(source = '.', opts = {}) {
    return this._stream((push) => this._make(source, opts, push))
  }

  install(source = '.', opts = {}) {
    return this._stream((push) => this._install(source, opts, push))
  }

  step(command, what, opts = {}) {
    const { root = this.root, host = null, env = {}, asked = null } = opts

    return this._stream((push) => this._handed(command, what, root, push, env, host, asked))
  }

  _stream(op) {
    const waiting = new Set()

    const stream = new Opstream(async () => {
      await this.ready()
      await op(push)
    }, {})

    function push(tag, data = {}) {
      stream.push({ tag, data })
    }

    push.approve = (data) =>
      new Promise((answered) => {
        waiting.add(answered)

        push('approve', {
          ...data,
          answer: (ok) => {
            waiting.delete(answered)
            answered(ok === true)
          }
        })
      })

    stream._predestroy = () => {
      for (const answered of waiting) answered(false)
      waiting.clear()
    }

    return stream
  }

  async _peers() {
    if (this.store === null) this.store = new Corestore(path.join(this.dir, 'corestore'))

    await this.store.ready()

    if (this.swarm === null) {
      const keyPair = await this.store.createKeyPair('pear-repo')
      this.swarm = new Hyperswarm({ keyPair, bootstrap: this.bootstrap })
      this.swarm.on('connection', (socket) => this.store.replicate(socket))
    }
  }

  async _resolved(parsed, name, link) {
    if (this._resolver === null) return link

    const found = await this._resolver({ key: parsed.key, name })
    if (!found || !found.key) return link

    const to = { name, key: found.key }
    if (Number.isInteger(found.length)) {
      to.length = found.length
      to.fork = Number.isInteger(found.fork) ? found.fork : 0
    }
    return to
  }

  async remote(link) {
    if (this._remotes === null) this._remotes = new Map()

    const held = this._remotes.get(link)

    if (held !== undefined) return held

    await this._peers()

    const parsed = parseLink(link)
    const name = parsed.pathname.split('/')[1] || null

    if (name === null) {
      throw ERR_INVALID_LINK(`Could not read a repository name from ${link}`, { link })
    }

    const remote = new Remote(this.store.namespace(name), await this._resolved(parsed, name, link))

    this._remotes.set(link, remote)

    await remote.ready()

    this.swarm.join(remote.discoveryKey, { server: false, client: true })

    return remote
  }

  async _undrive(key) {
    if (this._drives === null) return

    const id = z32.encode(key)
    const drive = this._drives.get(id)

    if (drive === undefined) return

    this._drives.delete(id)

    try {
      await drive.close()
    } catch {
      // Read already, and going away either way.
    }
  }

  async _drive(key, address) {
    if (key === null) {
      throw new Error(`${address} is not a pear:// key link — a drive is read by key, not by alias`)
    }

    if (this._drives === null) {
      await this._peers()
      this._drives = new Map()
    }

    const id = z32.encode(key)
    let drive = this._drives.get(id)

    if (drive === undefined) {
      drive = new Hyperdrive(this.store.session(), key) // a drive closes the store it is given
      this._drives.set(id, drive)

      const done = drive.findingPeers()
      this.swarm.join(drive.discoveryKey, { server: false, client: true })
      this.swarm.flush().then(done, done)

      const opened = Promise.withResolvers()
      const unopened = new Error(`Timed out opening ${address}`)

      const opening = setTimeout(() => opened.reject(unopened), DRIVE)
      const readying = Promise.race([drive.ready(), opened.promise])

      readying.catch(noop).finally(() => clearTimeout(opening))

      await readying

      const peered = Promise.withResolvers()
      const nobody = new Error(`Timed out finding a peer for ${address}`)

      const peering = setTimeout(() => peered.reject(nobody), DRIVE)
      const updating = Promise.race([drive.core.update({ wait: true }), peered.promise])

      updating.catch(noop).finally(() => clearTimeout(peering))

      await updating
    }

    return drive
  }

  async _driveVersion(key, address) {
    const drive = await this._drive(key, address)
    const read = Promise.withResolvers()
    const unanswered = new Error(
      `Timed out reading /package.json from ${address} — no peer answered`
    )

    const reading = setTimeout(() => read.reject(unanswered), DRIVE)
    const got = Promise.race([drive.get('/package.json'), read.promise])

    got.catch(noop).finally(() => clearTimeout(reading))

    const body = await got

    if (body === null) throw new Error(`${address} has no /package.json`)

    try {
      return JSON.parse(body.toString()).version || null
    } catch (err) {
      throw new Error(`${address} has a package.json that is not JSON: ${err.message}`)
    }
  }

  _uninstalled(dir) {
    if (fs.existsSync(path.join(dir, 'node_modules'))) return false

    const file = path.join(dir, 'package.json')

    if (fs.existsSync(file) === false) return false

    let manifest = {}

    try {
      manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (err) {
      throw ERR_OPERATION_FAILED(`Could not read ${file}: ${err.message}`, {
        file,
        reason: err.message
      })
    }

    return Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).length > 0
  }

  async _resolve(root, opts, push) {
    const step = this._lifecycle.resolve

    if (step === false) return null

    await this._audit(push)

    const resolved = await this._step('resolve', root, opts, push, () =>
      this._tree(root, opts, push)
    )

    push('met', { tools: Object.keys(this._toolchain).length })

    return resolved
  }

  async _audit(push) {
    const label = this._toolLabel

    for (const name of Object.keys(this._toolchain)) {
      await this._assert(declared(name, this._toolchain[name], { label }), push)
    }
  }

  async _assert(entry, push) {
    const { version, from } = Versions.installed(entry)

    if (version === null || Versions.matches(version, entry.range) === false) {
      let offers = null

      try {
        offers = await this.versions.offers(entry)
      } catch (err) {
        push('unresolved', { tool: entry.name, source: describe(entry), message: err.message })
      }

      const hint = advice(entry, offers, Versions.fits(offers, entry.range), this._invocation)

      if (version === null) {
        throw ERR_NOT_FOUND(
          `${entry.name} is not installed, and ${this._toolLabel}.${entry.name} needs ${entry.range || 'it'}\n` +
            `It comes from ${describe(entry)}${hint}`,
          { tool: entry.name, range: entry.range, source: describe(entry), label: this._toolLabel }
        )
      }

      throw ERR_UNSATISFIED(
        `${entry.name} ${version} does not satisfy ${this._toolLabel}.${entry.name} (${entry.range})` +
          (entry.address === null ? '' : `\nIt comes from ${entry.address}`) +
          hint,
        {
          tool: entry.name,
          version,
          range: entry.range,
          address: entry.address,
          label: this._toolLabel
        }
      )
    }

    push('tool', { tool: entry.name, version, from, link: entry.address })

    return version
  }

  async _tree(root, opts, push) {
    const file = path.join(root, 'package.json')
    let manifest = {}

    if (fs.existsSync(file)) {
      try {
        manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
      } catch (err) {
        throw ERR_OPERATION_FAILED(`Could not read ${file}: ${err.message}`, {
          file,
          reason: err.message
        })
      }
    }

    const tree = survey(manifest)
    const met = tree.unmet.length === 0
    const configured = met ? this._met : this._unmet
    const asked = met ? opts.met : opts.unmet
    const command = asked === undefined ? configured : asked

    push('surveyed', { pear: tree.pear.length, unmet: tree.unmet.length, total: tree.total })

    if (tree.pear.length > 0) {
      const npmrc = path.join(root, '.npmrc')
      const keys = fs.existsSync(npmrc) ? {} : null
      const problems = []

      if (keys !== null) {
        for (const line of fs.readFileSync(npmrc, 'utf8').split(/\r?\n/)) {
          const at = line.indexOf('=')
          if (at === -1 || line.trim().startsWith(';') || line.trim().startsWith('#')) continue
          keys[line.slice(0, at).trim()] = line.slice(at + 1).trim()
        }
      }

      for (const key of Object.keys(NPMRC)) {
        const want = NPMRC[key]
        const has = keys === null ? undefined : keys[key]

        if (has === want) continue

        problems.push({
          what: 'npmrc',
          key,
          want,
          found: has === undefined ? null : has,
          message:
            keys === null ? npmrcMissing(npmrc, key, want) : npmrcNeeds(npmrc, key, want, has)
        })
      }

      if (which(GIP_NPM_GIT) === null) {
        problems.push({
          what: 'helper',
          key: GIP_NPM_GIT,
          message: gipMissing(GIP_NPM_GIT, 'npm uses it as its git to fetch a pear dependency.')
        })
      }

      for (const problem of problems) push('blocked', problem)

      if (problems.length > 0) {
        throw ERR_OPERATION_FAILED(
          `${tree.pear.length} of ${tree.total} dependencies are pear links, which cannot install here:\n\n` +
            problems.map((problem) => '  ' + problem.message).join('\n\n'),
          { pear: tree.pear.length, total: tree.total, problems }
        )
      }
    }

    if (!command) return

    await this._handed(command, 'dependencies', root, push)
  }

  async _approve(what, command, cwd, push) {
    if (this.confirm === false) return false

    if (this._itself(command)) return false

    if (this._ask !== null) {
      if (this._ask({ what, command, cwd }) === true) return false

      throw ERR_DECLINED(`Declined: ${command}\nNothing further was run.`, {
        command,
        step: what,
        cwd
      })
    }

    if (await push.approve({ what, command, cwd })) return true

    throw ERR_DECLINED(`Declined: ${command}\nNothing further was run.`, {
      command,
      step: what,
      cwd
    })
  }

  _itself(command) {
    return this._invocation !== null && command.startsWith(this._invocation)
  }

  async _handed(command, what, root, push, extra = {}, host = null, approved = null) {
    const asked = approved === null ? await this._approve(what, command, root, push) : approved

    push(what === 'prepare' ? 'preparing' : 'script', { command, step: what, host, asked })

    return shell(command, {
      cwd: root,
      inherit: this._inherit,
      onOutput: (chunk) => push('output', { command, chunk }),
      env: environ({ ...extra, PEAR_MAKE_CONFIRM: this.confirm ? '1' : '0' })
    })
  }

  async _step(name, root, opts, push, builtin = null) {
    const step = this._lifecycle[name]

    if (step === false) return null

    if (typeof step === 'function') {
      return await step({
        ...opts,
        dir: root,
        confirm: this.confirm,
        push,
        shell: (command, what = 'run', extra = {}) =>
          this._handed(command, what, root, push, { ...stepping(name, root), ...extra })
      })
    }

    if (typeof step === 'string' && step.trim() !== '') {
      const command = step.trim()

      if (reentry(name, root) === false) {
        return await this._spawned(name, command, root, opts, push)
      }

      if (builtin === null) {
        throw ERR_STEP_REENTERED(
          `The "${name}" step is this process: "${command}" would spawn it again, ` +
            `and pear-repo has no "${name}" of its own to run instead`,
          { step: name, command, root }
        )
      }

      return builtin()
    }

    if (builtin === null) {
      throw ERR_STEP_MISSING(
        `Nothing to ${name}: the config declares no "${name}" step and pear-repo has none of its own`,
        { step: name, root }
      )
    }

    return builtin()
  }

  async _spawned(name, command, root, opts, push) {
    const explicit = Array.isArray(opts.hosts) && opts.hosts.length > 0
    const wanted = explicit ? opts.hosts.map((host) => this._supported(host)) : [current()]
    const runs =
      name === 'make'
        ? wanted.map((host) => ({ host, args: explicit ? ['--host', host] : [] }))
        : [{ host: wanted[0], args: name === 'release' ? wanted : [] }]

    for (const { host, args } of runs) {
      const pass = /^npm(\.cmd)?\s+run\s/.test(command) ? ['--', ...args] : args
      const line = args.length === 0 ? command : command + ' ' + pass.join(' ')

      await this._handed(
        line,
        name,
        root,
        push,
        {
          ...stepping(name, root),
          PEAR_MAKE_HOST: host,
          PEAR_MAKE_HOSTS: wanted.join(' ')
        },
        host
      )
    }

    return { command, hosts: wanted }
  }

  _supported(host) {
    assertHost(host)

    if (this._hosts === null || this._hosts.includes(host)) return host

    const where = this._label ? `${this._label}.hosts` : 'the hosts this project supports'

    throw ERR_INVALID_INPUT(`${host} is not in ${where} (${this._hosts.join(', ')})`, {
      host,
      hosts: this._hosts,
      where
    })
  }

  _makeDir(root) {
    return path.join(path.resolve(root, this._out), 'make')
  }

  _built(root) {
    const dir = this._makeDir(root)
    const entries = fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []
    const found = entries
      .filter((entry) => entry.isDirectory() && HOSTS[entry.name] !== undefined)
      .map((entry) => entry.name)
      .filter((host) => this._hosts === null || this._hosts.includes(host))
      .sort()

    if (found.length === 0) {
      const hint =
        this._invocation === null ? '' : `\nrun: ${this._invocation} --host <host>, then release`

      throw ERR_NOT_FOUND(`Nothing to release: ${dir} holds no built host${hint}`, { dir })
    }

    return found
  }

  async _release(root, opts, push) {
    const { paths, hosts, to } = opts
    const step = this._lifecycle.release

    if (typeof step === 'string' && to) {
      throw ERR_INVALID_INPUT(
        `to cannot be honoured by "${step}" — a release the project collects itself decides\n` +
          'where its deployment folder goes.',
        { step, to }
      )
    }

    const release = path.join(path.resolve(root, this._out), 'release')
    const configured = root === this.root && this._to !== null ? path.resolve(root, this._to) : null
    const target = to ? path.resolve(to) : configured || release

    const collected = await this._step('release', root, opts, push, async () => {
      const sources =
        paths && paths.length > 0
          ? paths.map((dir) => {
              const resolved = path.resolve(dir)
              return { host: assertHost(path.basename(resolved)), dir: resolved, named: true }
            })
          : (hosts && hosts.length > 0 ? hosts : this._built(root))
              .map((host) => this._supported(host))
              .map((host) => ({
                host,
                dir: path.join(this._makeDir(root), host),
                named: hosts && hosts.length > 0
              }))

      const options = {}
      const apps = []

      for (const { host, dir, named } of sources) {
        const hint =
          this._invocation === null
            ? `${host} is not built`
            : `run: ${this._invocation} --host ${host}`

        if (fs.existsSync(dir) === false) {
          const missing = `missing ${dir} — ${hint}`

          throw ERR_NOT_FOUND(named ? missing : `Nothing to release for ${host}: ${missing}`, {
            host,
            dir
          })
        }

        const { option } = HOSTS[host]
        const files = fs.readdirSync(dir).filter((name) => name.startsWith('.') === false)

        if (files.length === 0) throw ERR_NOT_FOUND(`${dir} is empty — ${hint}`, { host, dir })

        for (const name of files) {
          const file = path.join(dir, name)
          options[option] = [...(options[option] || []), file]
          apps.push({ host, path: file })
        }
      }

      if (this._prepare) await this._handed(this._prepare, 'prepare', root, push)

      push('releasing', { target, apps })

      const build = pearBuild({
        ...options,
        target,
        package: path.join(root, 'package.json'),
        config: this._passConfig ? path.resolve(root, this._passConfig) : undefined
      })

      build.on('mirrored', ({ from, to }) => push('mirrored', { from, to }))
      build.on('error', noop) // it both emits and rejects, and done() is where it is read

      await build.done()

      return { target, apps }
    })

    const result = collected || { target, apps: [] }

    push('released', { target: result.target || target, apps: result.apps || [] })

    return { target: result.target || target, apps: result.apps || [] }
  }

  async _make(source, opts, push) {
    const to = opts.install === true ? null : opts.install || null
    const placing = to !== null || opts.install === true
    const releasing = {
      ...opts,
      to: undefined,
      hosts: opts.hosts && opts.hosts.length > 0 ? opts.hosts : [current()]
    }

    if (isLink(source)) {
      if (placing === false) {
        throw ERR_INVALID_INPUT(
          `${source} is a repository to clone — nothing would be kept without an install destination`,
          { source }
        )
      }

      const asked = parseLink(source)
      const name = path.posix.basename(asked.pathname)

      if (!name) {
        throw ERR_INVALID_LINK(`Could not read a repository name from ${source}`, { link: source })
      }

      let link = asked.address
      let checkout = opts.ref || null

      try {
        const chosen = await this.versions.resolve(name, asked)
        link = chosen.address
        checkout = chosen.ref ?? checkout
        if (checkout !== null) push('selected', { link: source, ref: checkout, id: chosen.id })
      } catch (err) {
        if (asked.semver !== null || asked.ref !== null) throw err
      }

      const work = path.join(this.dir, 'clone')
      const dir = path.join(work, name)

      fs.rmSync(work, { recursive: true, force: true })
      fs.mkdirSync(work, { recursive: true })

      push('cloning', { link, ref: checkout, dir })

      const git = need('git', 'an install from source clones the repository')

      await run(git, ['clone', Versions.stored(link, this._storage), dir], {
        inherit: this._inherit,
        onOutput: (chunk) => push('output', { command: 'git clone', chunk })
      })

      if (checkout !== null) {
        await run(git, ['-C', dir, 'checkout', checkout], {
          inherit: this._inherit,
          onOutput: (chunk) => push('output', { command: 'git checkout', chunk })
        })
      }

      await this._resolve(dir, opts, push)

      push('compiling', { dir, host: current() })

      await this._step('make', dir, opts, push)

      const released = await this._release(dir, releasing, push)

      await this._place(released.target, to, push)

      try {
        fs.rmSync(work, { recursive: true, force: true })
      } catch {
        // gc owns this directory either way.
      }

      return { link, dir, target: released.target }
    }

    const dir = path.resolve(source)

    if (fs.existsSync(dir) === false) {
      throw ERR_INVALID_PROJECT_DIR(`No such path: ${dir}`, { dir })
    }

    if (fs.existsSync(path.join(dir, 'by-arch'))) {
      if (placing === false) {
        throw ERR_INVALID_INPUT(
          `${dir} is already a deployment folder — pass an install destination to place it`,
          { dir }
        )
      }

      await this._place(dir, to, push)

      return { target: dir }
    }

    const project =
      fs.existsSync(path.join(dir, 'package.json')) || fs.existsSync(path.join(dir, 'pear.json'))

    if (project === false) {
      if (placing === false) {
        throw ERR_INVALID_PROJECT_DIR(
          `${dir} has no package.json or pear.json — there is nothing to build here`,
          { dir }
        )
      }

      const collected = await this._release(
        this.root,
        { ...opts, paths: [dir], to: undefined },
        push
      )

      await this._place(collected.target, to, push)

      return collected
    }

    if (this._uninstalled(dir)) await this._resolve(dir, opts, push)

    const made = await this._step('make', dir, opts, push)

    if (placing === false) {
      return { dir, made }
    }

    const released = await this._release(dir, releasing, push)

    await this._place(released.target, to, push)

    return { dir, target: released.target }
  }

  _install(source, opts, push) {
    const to = opts.to || null

    if (isDrive(source)) return this._place(source, to, push)

    return this._make(source, { ...opts, install: to === null ? true : to }, push)
  }

  async _place(source, to, push) {
    const scratch = path.join(this.dir, 'install')
    const install = new Place({ to, scratch, push, home: this._home })
    const host = current()

    fs.rmSync(scratch, { recursive: true, force: true })
    fs.mkdirSync(scratch, { recursive: true })

    push('installing', { target: source, to })

    if (isDrive(source)) {
      const link = parseLink(source)
      const pear = need('pear', 'an app at a pear:// link is installed with it')
      const args = [
        'install',
        link.address,
        ...(to ? ['--to', to] : []),
        ...(this.bootstrap ? ['--dht-bootstrap', nodes(this.bootstrap)] : [])
      ]

      const command = `pear ${args.join(' ')}`
      const asked = await this._approve('install', command, this.root, push)

      push('script', { command, step: 'install', host: null, asked })

      await run(pear, args, {
        inherit: this._inherit,
        onOutput: (chunk) => push('output', { command, chunk })
      })
    } else {
      await install.folder(path.resolve(source), host)
    }

    push('installed', { target: source, to })
  }
}
