const fs = require('fs')
const path = require('path')
const proc = require('process')
const { spawn } = require('child_process')
const tmp = require('test-tmp')
const z32 = require('z32')
const createTestnet = require('hyperdht/testnet')
const Corestore = require('corestore')
const Hyperswarm = require('hyperswarm')
const Hyperdrive = require('hyperdrive')
const Localdrive = require('localdrive')
const { GipLocalDB } = require('gip-transport')

const Repo = require('..')

async function ops(stream, opts = {}) {
  const { approve = false } = opts
  const all = []

  for await (const op of stream) {
    all.push(op)
    if (approve && op.tag === 'approve') op.data.answer(true)
  }

  return all
}

function tags(all) {
  return all.map((op) => op.tag)
}

function first(all, tag) {
  const op = all.find((entry) => entry.tag === tag)
  return op === undefined ? null : op.data
}

function hosts() {
  return ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64']
}

function windows() {
  return Repo.current().startsWith('win32')
}

async function project(t, config = {}, files = {}, pkg = {}) {
  const root = await tmp(t)

  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'fixture', version: '1.0.0', ...pkg }, null, 2)
  )

  for (const name of Object.keys(files)) {
    fs.writeFileSync(path.join(root, name), files[name])
  }

  // Windows reads its program directory out of the environment rather than the
  // home it was given, so a test with a home of its own says so there too.
  if (config.home) {
    const was = proc.env.LOCALAPPDATA

    proc.env.LOCALAPPDATA = path.join(config.home, 'AppData', 'Local')

    t.teardown(() => {
      proc.env.LOCALAPPDATA = was ?? ''
    })
  }

  return { root, confirm: false, label: 'pear.json#make', hosts: hosts(), ...config }
}

function binary(name) {
  return windows() ? name + '.exe' : name
}

function bundle(name) {
  const host = Repo.current()

  return name + (host.startsWith('darwin') ? '.app' : windows() ? '.msix' : '.AppImage')
}

function container(dir, name) {
  const host = Repo.current()
  const ext = host.startsWith('darwin') ? '.app' : host.startsWith('win32') ? '.msix' : '.AppImage'
  const dest = path.join(dir, name + ext)

  if (host.startsWith('linux') === false) {
    fs.writeFileSync(dest, 'container')
    return name + ext
  }

  fs.writeFileSync(
    dest,
    `#!/bin/sh
case "$2" in
  *usr/share/icons*)
    mkdir -p squashfs-root/usr/share/icons/hicolor/48x48/apps
    printf 'png' > squashfs-root/usr/share/icons/hicolor/48x48/apps/${name}.png
    ;;
  *${name}.desktop)
    mkdir -p squashfs-root
    printf 'Exec=/gone\\nTryExec=/gone\\nName=${name}\\n' > squashfs-root/${name}.desktop
    ;;
esac
exit 0
`
  )
  fs.chmodSync(dest, 0o755)

  return name + ext
}

// Stands in for the gip remote the repo would open, so no swarm is needed.
function remoting(repo) {
  const remote = {
    key: Buffer.alloc(32),
    discoveryKey: Buffer.alloc(32),
    core: { on() {}, fork: 0, length: 1 },
    update: () => Promise.resolve(),
    getAllRefs: () => Promise.resolve([]),
    close: () => Promise.resolve()
  }

  repo.remote = () => Promise.resolve(remote)

  return remote
}

async function audit(t, config = {}) {
  const { lifecycle, ...rest } = config

  return ops(
    new Repo({
      ...(await project(t)),
      ...rest,
      lifecycle: { resolveUnmet: false, ...lifecycle }
    }).resolve()
  )
}

function reader(trees, name) {
  const dir = path.join(trees, name)

  return function (dep, spec) {
    const file = path.join(dir, 'deps', dep + '.json')
    if (fs.existsSync(file) === false) return null

    const found = JSON.parse(fs.readFileSync(file, 'utf8'))
    const pin = /pear\/(\d+\.\d+)\./.exec(spec)

    return pin === null ? found : { ...found, id: pin[1] }
  }
}

function tree(trees, name) {
  return JSON.parse(fs.readFileSync(path.join(trees, name, 'package.json'), 'utf8'))
}

function remoted(id, refs = [], length = 7) {
  const listeners = []

  return {
    key: z32.decode(id),
    discoveryKey: Buffer.alloc(32),
    core: {
      fork: 0,
      length,
      on: (name, fn) => listeners.push([name, fn]),
      emit: (name) => listeners.filter(([at]) => at === name).forEach(([, fn]) => fn())
    },
    update: () => Promise.resolve(),
    getAllRefs: () => Promise.resolve(refs.map((ref) => ({ ref }))),
    close: () => Promise.resolve()
  }
}

function making(t, opts = {}) {
  const { id, ops: emitted = [], writes = {} } = opts
  const calls = []

  return {
    calls,
    repo: {
      remote: () => Promise.resolve(opts.remote ?? remoted(id)),
      make(link, made) {
        calls.push({ link, ...made })

        if (made.install) {
          fs.mkdirSync(made.install, { recursive: true })
          for (const name of Object.keys(writes)) {
            fs.writeFileSync(path.join(made.install, name), writes[name])
          }
        }

        return (async function* () {
          for (const op of emitted) yield op
        })()
      }
    }
  }
}

async function served(t, files) {
  const testnet = await createTestnet(3, t.teardown)
  const store = new Corestore(await tmp(t))
  const drive = new Hyperdrive(store)

  await drive.ready()

  for (const name of Object.keys(files)) await drive.put(name, Buffer.from(files[name]))

  const swarm = new Hyperswarm({ bootstrap: testnet.bootstrap })

  swarm.on('connection', (socket) => store.replicate(socket))
  await swarm.join(drive.discoveryKey, { server: true, client: false }).flushed()

  t.teardown(async () => {
    await swarm.destroy()
    await drive.close()
    await store.close()
  })

  return { bootstrap: testnet.bootstrap, key: z32.encode(drive.key), drive }
}

// git, with the environment the gip helper reads: which testnet to join, and no
// self-update over the real one. Async, because the testnet is in this process
// and spawnSync would stop it answering.
function git(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-c', 'user.email=t@t.t', '-c', 'user.name=t', ...args], {
      cwd,
      stdio: ['ignore', 'ignore', 'pipe']
    })

    let stderr = ''

    child.stderr.on('data', (data) => (stderr += data))
    child.once('error', reject)
    child.once('exit', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`git ${args.join(' ')} failed:\n${stderr}`))
    })
  })
}

// A git repository of the fixture at a version, tagged, pushed into a gip
// remote, and left seeded on the testnet for the rest of the test to read.
async function repository(t, opts = {}) {
  const { fixture, version = '2.0.0', tags: wanted = ['v' + version], branches = [] } = opts

  const testnet = await createTestnet(3, t.teardown)
  const bootstrap = testnet.bootstrap.map((node) => `${node.host}:${node.port}`)

  const was = { GIP_BOOTSTRAP: proc.env.GIP_BOOTSTRAP, GIP_NO_UPDATES: proc.env.GIP_NO_UPDATES }

  proc.env.GIP_BOOTSTRAP = bootstrap.join(',')
  proc.env.GIP_NO_UPDATES = '1'

  t.teardown(() => {
    proc.env.GIP_BOOTSTRAP = was.GIP_BOOTSTRAP ?? ''
    proc.env.GIP_NO_UPDATES = was.GIP_NO_UPDATES ?? ''
  })

  const work = await tmp(t)
  const store = await tmp(t)

  await new Localdrive(fixture).mirror(new Localdrive(work)).done()

  const manifest = path.join(work, 'package.json')
  const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'))

  fs.writeFileSync(manifest, JSON.stringify({ ...pkg, version }, null, 2) + '\n')

  await git(['init', '-q', '-b', 'main'], work)
  await git(['add', '-A'], work)
  await git(['commit', '-qm', version], work)

  for (const tag of wanted) await git(['tag', tag], work)
  for (const branch of branches) await git(['branch', branch], work)

  // The writer holds the store, so it is closed before the helper opens it.
  const writer = new GipLocalDB({ dir: store, bootstrap: testnet.bootstrap })

  await writer.ready()

  const remote = await writer.createRemote('update')
  const link = remote.url

  await writer.close()

  await git(['push', `${link}?storage=${store}`, '--all'], work)
  await git(['push', `${link}?storage=${store}`, '--tags'], work)

  const seeder = new GipLocalDB({
    dir: store,
    swarm: new Hyperswarm({ dht: testnet.createNode({ ephemeral: false, firewalled: false }) })
  })

  await seeder.ready()
  await seeder.openRemotes()

  t.teardown(() => seeder.close())

  return { bootstrap: testnet.bootstrap, link, work, store, seeder, version }
}

// A repo that reads gip through a store of its own, so the user's ~/.gip is
// left alone, and places into a home of its own for the same reason.
async function repo(t, opts = {}) {
  // The fixture is built where it was cloned, so the modules its make step
  // needs are reached from here rather than from a tree it does not have.
  const was = proc.env.NODE_PATH

  proc.env.NODE_PATH = path.join(__dirname, '..', 'node_modules')

  t.teardown(() => {
    proc.env.NODE_PATH = was ?? ''
  })

  const made = new Repo({
    root: await tmp(t),
    dir: await tmp(t),
    storage: await tmp(t),
    home: await tmp(t),
    confirm: false,
    hosts: [Repo.current()],
    lifecycle: { make: 'node make.js' },
    ...opts
  })

  t.teardown(() => made.close())

  return made
}

module.exports = {
  ops,
  tags,
  first,
  hosts,
  windows,
  project,
  binary,
  bundle,
  container,
  remoting,
  audit,
  reader,
  tree,
  remoted,
  making,
  served,
  git,
  repository,
  repo
}
