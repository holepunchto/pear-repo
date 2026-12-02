// End to end, against a real git repository served over a private testnet:
// gip holds the repository, git clones it through the helper, and pear-repo
// builds, releases, installs and updates from it. Minutes, not seconds — the
// fast tests are in index.js.
const test = require('brittle')
const fs = require('fs')
const path = require('path')
const proc = require('process')
const { spawn } = require('child_process')
const tmp = require('test-tmp')
const z32 = require('z32')
const Localdrive = require('localdrive')
const Hyperswarm = require('hyperswarm')
const createTestnet = require('hyperdht/testnet')
const { GipLocalDB } = require('gip-transport')
const { once } = require('bare-events')

const Repo = require('..')
const spawning = require('../lib/spawn.js')

const { current } = Repo

const FIXTURE = path.join(__dirname, 'fixtures', 'update')
const TIMEOUT = 300000

async function ops(stream) {
  const all = []

  for await (const op of stream) {
    all.push(op)
    if (op.tag === 'approve') op.data.answer(true)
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

// git, with the environment the gip helper reads: which testnet to join, and no
// self-update over the real one. Async, because the testnet is in this process
// and spawnSync would stop it answering.
function git(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-c', 'user.email=t@t.t', '-c', 'user.name=t', ...args], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe']
    })

    let stderr = ''

    child.stdout.on('data', () => {})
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
  const { version = '2.0.0', tags: wanted = ['v' + version] } = opts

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

  await new Localdrive(FIXTURE).mirror(new Localdrive(work)).done()

  const manifest = path.join(work, 'package.json')
  const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'))

  fs.writeFileSync(manifest, JSON.stringify({ ...pkg, version }, null, 2) + '\n')

  await git(['init', '-q', '-b', 'main'], work)
  await git(['add', '-A'], work)
  await git(['commit', '-qm', version], work)

  for (const tag of wanted) await git(['tag', tag], work)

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
  const made = new Repo({
    root: await tmp(t),
    dir: await tmp(t),
    storage: await tmp(t),
    home: await tmp(t),
    confirm: false,
    hosts: [current()],
    lifecycle: { make: 'node make.js' },
    ...opts
  })

  t.teardown(() => made.close())

  return made
}

test(
  'clone - a link is cloned at its tag, built, released and installed',
  { timeout: TIMEOUT },
  async (t) => {
    const served = await repository(t, { version: '2.0.0' })
    const installing = await repo(t, { bootstrap: served.bootstrap, confirm: true })
    const to = await tmp(t)

    const placed = await ops(installing.install(served.link, { to }))
    const order = tags(placed)

    t.absent(order.includes('error'), order.join(' '))

    t.is(first(placed, 'selected').ref, 'v2.0.0', 'the link resolved to its newest tag')
    t.is(first(placed, 'selected').id, '2.0.0', 'by the version that tag is')
    t.is(first(placed, 'cloning').ref, 'v2.0.0', 'and that is what git was told to clone')
    t.ok(first(placed, 'compiling').dir.endsWith('update'), 'the clone is built where it landed')
    t.is(first(placed, 'approve').command, 'node make.js', 'which it asked to run first')
    t.ok(
      order.indexOf('compiling') < order.indexOf('approve'),
      'after saying what it was for, in that order'
    )
    t.is(first(placed, 'script').command, 'node make.js', 'by the make step of the config')
    t.ok(first(placed, 'script').asked, 'the command was shown with the question, so it says so')
    t.ok(first(placed, 'releasing').apps.length > 0, 'what it built is collected')
    t.is(first(placed, 'app').version, '2.0.0', 'and placed, at the version in the clone')

    const exe = path.join(to, 'update')

    t.ok(fs.existsSync(exe), 'the binary is where it was asked for')

    const ran = spawning.capture(exe, [])

    t.is(ran.status, 0, 'it runs')
    t.is(ran.stdout.trim(), 'update 2.0.0', 'and it is the build of that tag')
  }
)

test(
  'updater - a tag newer than the running app is built from the repository and swapped in',
  { timeout: TIMEOUT },
  async (t) => {
    const served = await repository(t, { version: '2.0.0' })
    const building = await repo(t, { bootstrap: served.bootstrap, confirm: true })
    const app = path.join(await tmp(t), 'update')

    fs.writeFileSync(app, '#!/bin/sh\necho "update 1.0.0"\n', { mode: 0o755 })

    const updater = new Repo.Updater({
      repo: building,
      dir: await tmp(t),
      upgrade: served.link,
      name: 'update',
      version: '1.0.0',
      app,
      delay: 0
    })

    t.teardown(() => updater.close())

    const seen = []

    for (const name of ['updated', 'building', 'build-output', 'build-progress', 'built']) {
      updater.on(name, (data) => seen.push([name, data]))
    }

    await updater.ready()
    await once(updater, 'updated')

    t.is(updater.release.tag, 'v2.0.0', 'the tag on the repository is the release it offers')
    t.is(updater.release.version, '2.0.0', 'at the version that tag is')
    t.is(
      updater.release.link,
      `git+pear://0.${updater.release.length}.${z32.encode(updater.remote.key)}/update`,
      'pinned to the length the refs were read at'
    )
    t.is(updater.remote, await building.remote(served.link), 'read on the remote the repo opened')

    const before = spawning.capture(app, []).stdout.trim()

    await updater.applyUpdate()

    t.is(before, 'update 1.0.0', 'the app that was running was the old one')
    t.is(spawning.capture(app, []).stdout.trim(), 'update 2.0.0', 'and is now the build of the tag')
    t.is(updater.nextVersion, '2.0.0', 'which is the version it reports')
    t.absent(fs.existsSync(updater.next), 'the build it swapped in is cleared away')
    t.ok(
      seen.some(([name, data]) => name === 'build-progress' && data.phase === 'cloning'),
      'the build is a clone of the repository, reported as it goes'
    )
    t.ok(
      seen.some(([name, data]) => name === 'build-progress' && data.phase === 'approve'),
      'a repo that asks before it spawns was asked, and the updater answered it'
    )
    t.is(seen[seen.length - 1][0], 'build-progress', 'and the swap is the last thing said')
    t.is(seen[seen.length - 1][1].phase, 'swapping')
  }
)

// A commit and a tag pushed into the same gip remote, while it is being seeded:
// the helper hands the store session over rather than waiting on the lock.
async function tagged(served, version) {
  const manifest = path.join(served.work, 'package.json')
  const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'))

  fs.writeFileSync(manifest, JSON.stringify({ ...pkg, version }, null, 2) + '\n')

  await git(['commit', '-aqm', version], served.work)
  await git(['tag', 'v' + version], served.work)
  await git(['push', `${served.link}?storage=${served.store}`, '--all'], served.work)
  await git(['push', `${served.link}?storage=${served.store}`, '--tags'], served.work)
}

test(
  'updater - a tag pushed while it watches is the next update',
  { timeout: TIMEOUT },
  async (t) => {
    const served = await repository(t, { version: '2.0.0' })
    const building = await repo(t, { bootstrap: served.bootstrap })
    const app = path.join(await tmp(t), 'update')

    fs.writeFileSync(app, '#!/bin/sh\necho "update 2.0.0"\n', { mode: 0o755 })

    const updater = new Repo.Updater({
      repo: building,
      dir: await tmp(t),
      upgrade: served.link,
      name: 'update',
      version: '2.0.0',
      app,
      delay: 0
    })

    t.teardown(() => updater.close())

    await updater.ready()
    await updater._updating

    t.is(updater.release, null, 'the tag the app is already at is no update')

    const scheduled = once(updater, 'update-scheduled')
    const updated = once(updater, 'updated')

    await tagged(served, '3.0.0')

    t.ok(await scheduled, 'an append on the repository schedules another check')

    const [release] = await updated

    t.is(release.tag, 'v3.0.0', 'which finds the tag that was just pushed')

    await updater.applyUpdate()

    t.is(spawning.capture(app, []).stdout.trim(), 'update 3.0.0', 'and builds and swaps in that')
  }
)

// gip itself has no bootstrap flag, so what it would answer is shimmed. The
// shim goes on PATH before anything looks gip up, because a hit is cached.
async function shimmed(t, answer) {
  const bin = await tmp(t)
  const shim = path.join(bin, 'gip')
  const was = proc.env.PATH

  fs.writeFileSync(shim, '#!/bin/sh\n[ -n "$GIP_ANSWER" ] || exit 1\necho "$GIP_ANSWER"\n', {
    mode: 0o755
  })

  proc.env.PATH = bin + path.delimiter + was
  proc.env.GIP_ANSWER = answer || ''

  t.teardown(() => {
    proc.env.PATH = was
    proc.env.GIP_ANSWER = ''
  })

  return (next) => {
    proc.env.GIP_ANSWER = next || ''
  }
}

test(
  'clone - a repository with no release tag is cloned at whatever gip can pin',
  { timeout: TIMEOUT },
  async (t) => {
    const answer = await shimmed(t, '')
    const served = await repository(t, { version: '2.0.0', tags: [] })
    const installing = await repo(t, { bootstrap: served.bootstrap })

    const loose = await ops(installing.install(served.link, { to: await tmp(t) }))

    t.absent(tags(loose).includes('error'), tags(loose).join(' '))
    t.is(first(loose, 'unpinned').link, served.link, 'nothing to pin it to is said, and it goes on')
    t.absent(tags(loose).includes('selected'), 'there was no tag to select')
    t.is(first(loose, 'app').version, '2.0.0', 'and what is being served is what is built')

    const remote = served.seeder.getRemote('update')
    const pinned = `git+pear://${remote.core.fork}.${remote.core.length}.${z32.encode(remote.key)}/update`

    answer(pinned)

    const to = await tmp(t)
    const read = await ops(installing.install(served.link, { to }))

    t.absent(tags(read).includes('error'), tags(read).join(' '))
    t.alike(
      first(read, 'resolved'),
      { link: served.link, verlink: pinned },
      'a link gip can pin is pinned to the length it answers with'
    )
    t.is(first(read, 'cloning').link, pinned, 'and that is the link git is given')
    t.ok(fs.existsSync(path.join(to, 'update')), 'which builds and places the same as any other')
  }
)
