const { test } = require('brittle')
const fs = require('fs')
const path = require('path')
const process = require('process')
const tmp = require('test-tmp')
const z32 = require('z32')

const Repo = require('..')

const { parse, declared, linked, describe, remedy, advice, matches, fits, isPear, isLink } = Repo
const { survey, plan, current, assertHost } = Repo

const ID = 'g3dgn6r8gey3uao3kfcfd7tgcxrx8upq4bee6g9ndkbt7c79qnky'
const DRIVE = 'smw4thqaqed9iq6bae7a9cxd4fesruixgkafe38jny33ahs33igy'
const PEAR = `pear://${DRIVE}#semver:^3.7.0`
const KEY = `pear://${DRIVE}`
const HOSTS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64']

async function ops(stream) {
  const all = []
  for await (const op of stream) all.push(op)
  return all
}

function tags(all) {
  return all.map((op) => op.tag)
}

function first(all, tag) {
  const op = all.find((entry) => entry.tag === tag)
  return op === undefined ? null : op.data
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

  return { root, confirm: false, label: 'pear.json#make', hosts: HOSTS, ...config }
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

test('tools - parse() reads the source, name and range of a toolchain entry', (t) => {
  // host: carries no name, so a range written in a name's place is the range.
  t.is(parse('node', 'host:^1.2.3').range, '^1.2.3', 'host:^1.2.3 is the range it looks like')
  t.is(parse('node', '^1.2.3').range, '^1.2.3', 'which is what the shorthand reads as too')
  t.exception(() => parse('node', 'host:other'), /host: takes no name/, 'and a name is refused')

  t.alike(
    parse('npm', 'host:#semver:>=10'),
    {
      scheme: 'host',
      name: 'npm',
      tool: 'npm',
      address: null,
      key: null,
      range: '>=10',
      ref: null,
      pin: null
    },
    'a host: entry comes from the machine'
  )

  t.alike(
    parse('bare-build', 'npm:#semver:^1.7.0'),
    {
      scheme: 'npm',
      name: 'bare-build',
      tool: 'bare-build',
      address: null,
      key: null,
      range: '^1.7.0',
      ref: null,
      pin: null
    },
    'an npm: entry takes its package name from the key'
  )

  t.is(
    parse('bb', 'npm:bare-build#semver:^1.7.0').tool,
    'bare-build',
    'npm:<name> overrides the package name'
  )

  t.alike(
    parse('pear', PEAR),
    {
      scheme: 'drive',
      name: 'pear',
      tool: 'pear',
      address: KEY,
      key: z32.decode(DRIVE),
      range: '^3.7.0',
      ref: null,
      pin: null
    },
    'a pear:// entry carries the drive key, decoded'
  )

  t.alike(
    parse('tool', `git+pear://0.42.${ID}/tool#main`),
    {
      scheme: 'repo',
      name: 'tool',
      tool: 'tool',
      address: `git+pear://0.42.${ID}/tool`,
      key: z32.decode(ID),
      range: null,
      ref: 'main',
      pin: '0.42'
    },
    'a git+pear:// entry keeps its ref and its fork.length pin'
  )

  t.is(
    parse('tool', `git+pear://${ID}/tool#semver=^1.7.0`).range,
    '^1.7.0',
    'semver= parses the same as semver:'
  )

  t.is(
    parse('tool', `git+pear://${ID}/tool#semver:>=1 || ^2`).range,
    '>=1 || ^2',
    'a link is a URL, so a range in one is decoded rather than left encoded'
  )

  t.is(parse('npm', '>=10').scheme, 'host', 'a bare range on a host tool means the machine')
  t.is(parse('bare-build', '^1.7.0').scheme, 'npm', 'and means the npm registry for anything else')

  t.exception(() => parse('bare-build', undefined), /must be a version range, a link/)
  t.exception(() => parse('bare-build', ''), /must be a version range, a link/)

  t.is(
    parse('thing', 'github:holepunchto/thing').scheme,
    'foreign',
    'a spec only npm understands parses as foreign instead of throwing'
  )

  t.is(parse('thing', 'latest').scheme, 'foreign', 'a dist-tag is foreign too')
  t.ok(linked(parse('tool', `git+pear://${ID}/tool`)), 'a git+pear:// entry is a link')
  t.ok(
    linked(parse('tool', `git+file://pear/${ID}/tool`)),
    "including npm's git+file://pear/ spelling"
  )
  t.ok(linked(parse('tool', PEAR)))
  t.absent(linked(parse('bare-build', 'npm:#semver:^1.7.0')), 'an npm: entry is not a link')
  t.absent(linked(parse('npm', 'host:#semver:>=10')), 'and neither is a host: entry')

  t.exception(
    () => declared('bare-build', 'github:holepunchto/bare-build'),
    /only npm can resolve/,
    'declared() rejects it: a toolchain entry is never resolved by npm'
  )

  t.ok(isLink(`git+pear://${ID}/repo`))
  t.absent(isLink(`pear://${ID}`), 'a pear:// drive is not a repository to clone')
  t.absent(isLink('out/make/darwin-arm64'))
})

test('tools - matches() checks a version against a semver range', (t) => {
  t.ok(matches('1.6.2', '^1.6.2'))
  t.ok(matches('1.7.0', '^1.6.2'))
  t.absent(matches('2.0.0', '^1.6.2'))
  t.ok(matches('10.9.3', '>=10'))
  t.absent(matches('9.9.9', '>=10'))
  t.ok(matches('1.0.0', undefined), 'no range means no constraint')
  t.exception(() => matches('1.0.0', 'not-a-range'), /Invalid toolchain range/)
})

test('tools - describe(), remedy() and advice() build the install hint', (t) => {
  t.is(describe(parse('npm', 'host:#semver:>=10')), 'the machine')
  t.is(describe(parse('bb', 'npm:bare-build#semver:^1.7.0')), 'the npm registry (bare-build)')
  t.is(describe(parse('pear', PEAR)), KEY)

  t.is(
    remedy(parse('npm', 'host:#semver:>=10')),
    null,
    'a host tool has no install command: the machine owns its version'
  )

  t.is(remedy(parse('pear', PEAR), '3.8.0'), `pear install ${KEY}`)
  t.is(
    remedy(parse('tool', `git+pear://${ID}/tool`), '1.2.3'),
    `install git+pear://${ID}/tool`,
    'a repository names no tool when the caller gave none to name'
  )
  t.is(
    remedy(parse('tool', `git+pear://${ID}/tool`), '1.2.3', 'pear make'),
    `pear make install git+pear://${ID}/tool`,
    'and the caller own invocation when it did'
  )

  t.is(
    remedy(parse('bare-build', 'npm:#semver:^1.7.0'), '1.7.0'),
    'npm i -g bare-build@1.7.0',
    'the command names the version npm has, not the range'
  )

  const suggest = (spec, offers) => {
    const entry = parse('pear', spec)
    return advice(entry, offers, fits(offers, entry.range))
  }

  t.is(suggest(PEAR, null), '', 'no version read means no advice')

  t.is(suggest(`${KEY}#semver:^3.7.1`, '3.7.0'), '', 'a version outside the range gives no advice')

  t.is(
    suggest(`${KEY}#semver:^3.7.0`, '3.7.5'),
    `\nInstall 3.7.5 with: pear install ${KEY}`,
    'a version inside the range gives the install command'
  )

  t.is(fits('3.7.5', 'not-a-range'), null, 'an unparseable range fits nothing')
  t.is(suggest(`${KEY}#semver:not-a-range`, '3.7.5'), '', 'so there is no advice either')
})

test('hosts - assertHost() rejects a host it does not know', (t) => {
  t.is(assertHost('linux-x64'), 'linux-x64')
  t.exception(() => assertHost('plan9-amd64'), /Unsupported host/)
  t.ok(/^[a-z0-9]+-[a-z0-9]+$/.test(current()), `this host is ${current()}`)
})

test('toolchain - resolve() checks installed versions and installs nothing', async (t) => {
  const asserted = await audit(t, { toolchain: { git: '>=2' } })

  t.alike(tags(asserted), ['tool', 'surveyed', 'final'], 'the toolchain pass, then the tree survey')
  t.is(first(asserted, 'tool').tool, 'git')
  t.is(first(asserted, 'tool').from, 'host')
  t.ok(first(asserted, 'final').success)

  const nothing = await audit(t, {})
  t.alike(tags(nothing), ['surveyed', 'final'], 'no toolchain declared means no tool ops')

  const linked = await audit(t, { toolchain: { pear: 'host:#semver:^3.7.0' } })
  t.is(first(linked, 'tool').tool, 'pear')

  const bad = await audit(t, { toolchain: { npm: '>=9999' }, label: 'pear.json#make' })

  t.is(tags(bad)[0], 'error', 'a version outside the range is an error op, not a throw')
  t.ok(
    first(bad, 'error').message.includes('does not satisfy pear.json#make.toolchain.npm'),
    'and the message points at the config key, using the label'
  )
  t.absent(first(bad, 'final').success)

  const missing = await audit(t, { toolchain: { 'definitely-not-a-real-tool': '^1' } })

  t.ok(
    first(missing, 'error').message.includes('is not installed'),
    'a tool that is not installed is named in the error'
  )
})

test('toolchain - a pear:// alias has no key, so the drive cannot be read', async (t) => {
  const config = await project(t, {
    toolchain: { tool: 'pear://keet#semver:^1.0.0' },
    lifecycle: { resolveUnmet: false }
  })
  const repo = new Repo(config)
  const read = await ops(repo.resolve())
  await repo.close()

  // An alias has no key behind it, so the drive cannot be read. That is
  // reported, and the installed version is what the check falls back on.
  t.ok(
    tags(read).includes('error') || tags(read).includes('unresolved'),
    'an alias is reported rather than connected to'
  )
})

test('resolve - checks the toolchain, then surveys the dependency tree', async (t) => {
  const config = await project(
    t,
    { toolchain: { git: '>=2' }, lifecycle: { resolveUnmet: false } },
    {},
    { dependencies: { b4a: '^1.9.0' } }
  )

  const both = await ops(new Repo(config).resolve())

  t.alike(tags(both), ['tool', 'surveyed', 'final'], 'the toolchain is checked before the tree')
  t.alike(
    first(both, 'surveyed'),
    { pear: 0, unmet: 1, total: 1 },
    'a registry dependency counts as unmet'
  )

  const declared = await ops(
    new Repo({
      ...config,
      lifecycle: { resolveUnmet: false, toolchain: 'node tools.js' }
    }).resolve()
  )

  t.alike(
    tags(declared),
    ['tool', 'surveyed', 'final'],
    'lifecycle.toolchain is not a step, so declaring it changes nothing'
  )

  const nothing = await ops(new Repo({ ...config, toolchain: {} }).resolve())

  t.absent(tags(nothing).includes('tool'), 'an empty toolchain checks nothing')

  const resolved = await ops(
    new Repo({ ...config, lifecycle: { resolveUnmet: 'node -e "process.exit(0)"' } }).resolve()
  )

  t.alike(tags(resolved), ['tool', 'surveyed', 'script', 'final'])
  t.is(
    first(resolved, 'script').command,
    'node -e "process.exit(0)"',
    'the command that ran is on the script op'
  )

  const own = await project(
    t,
    { toolchain: { git: '>=2' }, lifecycle: { resolve: 'node record.js' } },
    { 'record.js': `require('fs').writeFileSync('resolved.txt', 'ran')` }
  )

  const theirs = await ops(new Repo(own).resolve())

  t.alike(
    tags(theirs),
    ['tool', 'script', 'final'],
    'lifecycle.resolve replaces the tree survey rather than running beside it'
  )
  t.is(first(theirs, 'script').command, 'node record.js')
  t.is(
    fs.readFileSync(path.join(own.root, 'resolved.txt'), 'utf8'),
    'ran',
    'and the command actually ran'
  )

  const skipped = await ops(new Repo({ ...config, lifecycle: { resolve: false } }).resolve())

  t.alike(tags(skipped), ['final'], 'resolve: false skips the toolchain check too')

  const bare = await project(t, { lifecycle: {} })
  const defaulted = await ops(new Repo(bare).resolve())

  t.absent(
    tags(defaulted).includes('script'),
    'with no command configured nothing is spawned: there is no default'
  )

  const asked = await ops(new Repo(bare).resolve({ met: 'npm install' }))

  t.is(
    first(asked, 'script').command,
    'npm install',
    'and opts.met supplies the command for a single run'
  )
})

test('resolve - runs resolveMet or resolveUnmet depending on the survey', async (t) => {
  const lifecycle = { resolveMet: 'node -e "0"', resolveUnmet: 'node -e "1"' }

  const registry = await project(t, { lifecycle }, {}, { dependencies: { b4a: '^1.9.0' } })
  const unmet = await ops(new Repo(registry).resolve())

  t.is(first(unmet, 'surveyed').unmet, 1, 'a registry dependency leaves the tree unmet')
  t.is(first(unmet, 'script').command, 'node -e "1"', 'so resolveUnmet is the command that runs')

  const bare = await project(t, { lifecycle })
  const met = await ops(new Repo(bare).resolve())

  t.is(first(met, 'surveyed').unmet, 0, 'every dependency is a pear link')
  t.is(first(met, 'script').command, 'node -e "0"', 'so resolveMet is the command that runs')

  const neither = await ops(new Repo({ ...bare, lifecycle: { resolveMet: false } }).resolve())

  t.absent(tags(neither).includes('script'), 'and false on the branch taken spawns nothing')

  const crossed = await ops(
    new Repo({ ...registry, lifecycle: { resolveMet: 'node -e "0"' } }).resolve()
  )

  t.absent(tags(crossed).includes('script'), 'the command for the other branch is not used')
})

test('resolve - a pear dependency needs git settings in .npmrc', async (t) => {
  const config = await project(
    t,
    { lifecycle: { resolveUnmet: false } },
    {},
    { dependencies: { alpha: `git+file://pear/${ID}/alpha` } }
  )

  const blocked = await ops(new Repo(config).resolve())

  t.is(
    first(blocked, 'surveyed').pear,
    1,
    "npm's git+file://pear/ spelling counts as a pear dependency"
  )
  t.ok(tags(blocked).includes('blocked'))
  t.ok(first(blocked, 'error').message.includes('.npmrc'), 'and the error names .npmrc')

  fs.writeFileSync(path.join(config.root, '.npmrc'), 'git=git+pear\nallow-git=all\n')

  const fine = await ops(new Repo(config).resolve())
  t.absent(tags(fine).includes('blocked'), 'with both keys set nothing is blocked')

  fs.writeFileSync(path.join(config.root, '.npmrc'), '; git=nope\ngit=git\nallow-git=all\n')

  const wrong = await ops(new Repo(config).resolve())
  t.is(
    first(wrong, 'blocked').key,
    'git',
    'comment lines are skipped, and the wrong value is named'
  )
  t.ok(first(wrong, 'blocked').message.includes('not "git=git"'))
})

// The make step is only reached through a clone, so release is used here to
// exercise the step dispatcher that every step shares.
test('lifecycle - a step is a command string, a function, or false', async (t) => {
  const config = await project(
    t,
    { lifecycle: { release: 'npm run release' } },
    {
      'record.js': `require('fs').writeFileSync('ran.txt', [process.argv.slice(2).join(' ') || 'none', process.env.PEAR_MAKE_CONFIRM].join('|'))`
    },
    { scripts: { release: 'node record.js' } }
  )

  const read = () => fs.readFileSync(path.join(config.root, 'ran.txt'), 'utf8')

  await ops(new Repo(config).release())
  t.is(read(), `${current()}|0`, 'the command is handed the host it is building for')

  await ops(new Repo(config).release({ hosts: ['linux-x64', 'win32-x64'] }))
  t.is(
    read(),
    'linux-x64 win32-x64|0',
    'every requested host is passed at once, and consent goes in the environment, ' +
      'because a flag here would belong to the project own command'
  )

  const own = []
  const fn = await ops(
    new Repo({ ...config, lifecycle: { release: (opts) => own.push(opts.dir) } }).release()
  )

  t.alike(own, [config.root], 'a function step is called with the directory')
  t.absent(tags(fn).includes('error'))

  const skipped = await ops(new Repo({ ...config, lifecycle: { release: false } }).release())
  t.absent(tags(skipped).includes('releasing'), 'false skips the step')
  t.absent(tags(skipped).includes('error'), 'and skipping is not an error')
})

test('lifecycle - a step that spawned this process is the builtin, not another spawn', async (t) => {
  const config = await project(
    t,
    { lifecycle: { release: 'npm run release' } },
    {
      'record.js': `require('fs').writeFileSync('ran.txt', [process.env.PEAR_REPO_STEP, process.env.PEAR_REPO_STEP_ROOT].join('|'))`
    },
    { scripts: { release: 'node record.js' } }
  )

  const made = path.join(config.root, 'out', 'make', current())

  fs.mkdirSync(made, { recursive: true })
  fs.writeFileSync(path.join(made, 'fixture'), 'x')

  const ran = path.join(config.root, 'ran.txt')
  const root = fs.realpathSync(config.root)

  t.teardown(() => {
    delete process.env.PEAR_REPO_STEP
    delete process.env.PEAR_REPO_STEP_ROOT
  })

  process.env.PEAR_REPO_STEP = 'release'
  process.env.PEAR_REPO_STEP_ROOT = path.join(root, 'elsewhere')

  const other = await ops(new Repo(config).release())

  t.ok(
    tags(other).includes('script'),
    'a step of another project is not this one, so it is spawned'
  )
  t.is(
    fs.readFileSync(ran, 'utf8'),
    `release|${root}`,
    'and the spawn says which step it is, and for which project'
  )

  fs.rmSync(ran)
  process.env.PEAR_REPO_STEP_ROOT = root

  const here = await ops(new Repo(config).release())

  t.absent(tags(here).includes('script'), 'the step is this process, so nothing is spawned')
  t.absent(fs.existsSync(ran), 'the project own command did not run again')
  t.ok(tags(here).includes('released'), 'pear-repo collected the release itself instead')

  process.env.PEAR_REPO_STEP = 'make'

  const named = await ops(new Repo(config).release())

  t.ok(tags(named).includes('script'), 'a step env for another step leaves this one alone')
})

test('release - errors when there is nothing built, or nowhere to put it', async (t) => {
  const config = await project(t)
  const made = path.join(config.root, 'out', 'make', 'linux-x64')

  fs.mkdirSync(made, { recursive: true })
  fs.writeFileSync(path.join(made, 'one'), 'x')
  fs.writeFileSync(path.join(made, '.DS_Store'), 'x')

  const missing = await ops(new Repo(config).release({ hosts: ['win32-x64'] }))
  t.ok(
    first(missing, 'error').message.includes('win32-x64 is not built'),
    'a host with nothing built says so, and names no tool it was not given'
  )

  const told = await ops(
    new Repo({ ...config, invocation: 'npm run make --' }).release({ hosts: ['win32-x64'] })
  )

  t.ok(
    first(told, 'error').message.includes('run: npm run make -- --host win32-x64'),
    'and names the caller own command when it has one'
  )

  const none = await ops(new Repo(await project(t)).release())

  t.ok(
    first(none, 'error').message.includes('Nothing to release for'),
    'a host nobody named is the host it runs on, and that has nothing to release either'
  )

  const empty = path.join(config.root, 'out', 'make', 'linux-arm64')
  fs.mkdirSync(empty, { recursive: true })

  const nothing = await ops(new Repo(config).release({ paths: [empty] }))
  t.ok(first(nothing, 'error').message.includes('is empty'))

  const elsewhere = await ops(
    new Repo({ ...config, lifecycle: { release: 'npm run release' } }).release({ to: '/tmp/x' })
  )

  t.ok(
    first(elsewhere, 'error').message.includes('to cannot be honoured'),
    'a project that collects its own release decides the target, so to is refused'
  )
})

test('make - a path that does not exist errors', async (t) => {
  const config = await project(t)
  const gone = await ops(new Repo(config).make(path.join(config.root, 'nope')))

  t.ok(first(gone, 'error').message.includes('No such path'))
})

test('make - runs the make step from the config, asking for consent first', async (t) => {
  const config = await project(
    t,
    { lifecycle: { make: 'npm run make' } },
    {
      'record.js': `const fs = require('fs')
fs.writeFileSync('made.txt', process.argv.slice(2).join(' ') || 'none')
fs.writeFileSync('consent.txt', process.env.PEAR_MAKE_CONFIRM)`
    },
    { scripts: { make: 'node record.js' } }
  )

  const read = () => fs.readFileSync(path.join(config.root, 'made.txt'), 'utf8')
  const consent = () => fs.readFileSync(path.join(config.root, 'consent.txt'), 'utf8')

  const asked = []
  const yes = ({ what, command }) => {
    asked.push({ what, command })
    return true
  }

  const plain = await ops(new Repo({ ...config, confirm: true, ask: yes }).make(config.root))

  t.ok(tags(plain).includes('script'), 'the make step ran')
  t.absent(tags(plain).includes('installing'), 'and nothing was installed')
  t.absent(tags(plain).includes('error'))
  t.alike(asked, [{ what: 'make', command: 'npm run make' }], 'consent was asked for, and granted')
  t.is(read(), 'none', 'no hosts means no arguments are added')
  t.is(consent(), '1', 'and PEAR_MAKE_CONFIRM is 1, so the child may prompt')

  const no = await ops(new Repo({ ...config, confirm: true, ask: () => false }).make(config.root))

  t.ok(
    first(no, 'error').message.includes('Declined'),
    'a declined prompt comes back as an error op'
  )
  t.absent(tags(no).includes('script'), 'and nothing is spawned')

  await ops(new Repo(config).make(config.root, { hosts: ['linux-x64'] }))
  t.is(read(), '--host linux-x64', '--host is the only argument added')
  t.is(consent(), '0', 'and PEAR_MAKE_CONFIRM is 0 when confirm is off')
})

test('make - with no ask of its own, the question is an op whoever reads answers', async (t) => {
  const config = await project(
    t,
    {
      confirm: true,
      lifecycle: {
        make: ({ dir, push, shell }) => {
          push('compiling', { dir, host: current() })
          return shell('npm run make', 'make')
        }
      }
    },
    { 'record.js': `require('fs').writeFileSync('made.txt', 'ran')` },
    { scripts: { make: 'node record.js' } }
  )

  const made = path.join(config.root, 'made.txt')

  const answered = async (answer) => {
    const all = []

    for await (const op of new Repo(config).make(config.root)) {
      all.push(op)
      if (op.tag === 'approve') op.data.answer(answer)
    }

    return all
  }

  const yes = await answered(true)
  const order = tags(yes)
  const asked = first(yes, 'approve')

  t.is(order.indexOf('compiling'), 0, 'the op pushed before the ask is the first one out')
  t.ok(
    order.indexOf('compiling') < order.indexOf('approve'),
    'the question travels the stream, so it cannot land before the op that introduces it'
  )
  t.ok(order.indexOf('approve') < order.indexOf('script'), 'and nothing runs until it is answered')
  t.is(asked.command, 'npm run make', 'the question carries the command')
  t.is(asked.what, 'make', 'the step that is asking')
  t.is(asked.cwd, config.root, 'and where it would run')
  t.is(typeof asked.answer, 'function', 'with the answer to call')
  t.ok(first(yes, 'script').asked, 'the command was already shown, so the script op says so')
  t.is(fs.readFileSync(made, 'utf8'), 'ran', 'and a yes spawned it')

  fs.rmSync(made)

  const no = await answered(false)

  t.ok(first(no, 'error').message.includes('Declined'), 'a no comes back as an error op')
  t.absent(tags(no).includes('script'), 'and nothing is spawned')
  t.absent(fs.existsSync(made), 'the command never ran')
})

test('make - a consumer that walks away from the question declines it', async (t) => {
  let settle = null
  const ended = new Promise((resolve) => (settle = resolve))

  const config = await project(t, {
    confirm: true,
    lifecycle: {
      make: ({ shell }) =>
        shell('node -e ""', 'make').then(
          () => settle('the command ran'),
          (err) => {
            settle(err.message)
            throw err
          }
        )
    }
  })

  for await (const op of new Repo(config).make(config.root)) {
    if (op.tag === 'approve') break
  }

  const waited = new Promise((resolve) => setTimeout(() => resolve('nobody answered'), 5000))

  t.ok(
    (await Promise.race([ended, waited])).includes('Declined'),
    'closing the stream is a no, not a run left waiting on an answer'
  )
})

test('make - a project with nothing installed is resolved before it is built', async (t) => {
  const steps = (all) => all.filter((op) => op.tag === 'script').map((op) => op.data.step)

  const lifecycle = {
    resolveUnmet: 'node record.js install',
    make: 'node record.js make'
  }

  const files = {
    'record.js': `require('fs').appendFileSync('ran.txt', process.argv[2] + '\\n')`
  }

  const fresh = await project(t, { lifecycle }, files, {
    dependencies: { 'a-dependency': '^1.0.0' }
  })

  const ran = (config) => {
    const file = path.join(config.root, 'ran.txt')
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  }

  const built = await ops(new Repo(fresh).make(fresh.root))

  t.absent(tags(built).includes('error'), tags(built).join(' '))
  t.ok(tags(built).includes('surveyed'), 'a declared tree with no node_modules is surveyed')
  t.alike(steps(built), ['dependencies', 'make'], 'and installed before the build step runs')
  t.is(ran(fresh), 'install\nmake\n', 'which is the order they ran in')

  fs.mkdirSync(path.join(fresh.root, 'node_modules'))
  fs.rmSync(path.join(fresh.root, 'ran.txt'))

  const again = await ops(new Repo(fresh).make(fresh.root))

  t.absent(tags(again).includes('surveyed'), 'a tree that is installed is left alone')
  t.alike(steps(again), ['make'], 'and the build is the only step')
  t.is(ran(fresh), 'make\n', 'nothing was installed')

  const nothing = await project(t, { lifecycle }, files)
  const bare = await ops(new Repo(nothing).make(nothing.root))

  t.absent(tags(bare).includes('surveyed'), 'a project that declares no dependencies has no tree')
  t.alike(steps(bare), ['make'], 'so there is nothing to resolve before building it')
})

test('make - a project that declares no make step has nothing to make', async (t) => {
  const config = await project(t, { lifecycle: { resolve: false } })
  const all = await ops(new Repo(config).make(config.root))

  t.ok(
    first(all, 'error').message.includes('Nothing to make'),
    'and pear-repo has no build of its own to fall back on'
  )
})

test('make - a function step is handed dir, target and shell()', async (t) => {
  const asked = []

  const config = await project(t, {
    lifecycle: {
      make: async ({ dir, target, shell }) => {
        asked.push({ dir, target })
        await shell(
          `node -e "require('fs').writeFileSync('prepared.txt', process.env.PEAR_MAKE_HOST)"`,
          'prepare',
          { PEAR_MAKE_HOST: 'linux-x64' }
        )
      }
    }
  })

  const made = await ops(new Repo(config).make(config.root, { target: ['production'] }))

  t.alike(
    asked,
    [{ dir: config.root, target: ['production'] }],
    'the step is handed the directory and the target'
  )
  t.ok(tags(made).includes('preparing'), 'a command run through shell() is reported on the stream')
  t.is(
    fs.readFileSync(path.join(config.root, 'prepared.txt'), 'utf8'),
    'linux-x64',
    'and it ran with the environment the step asked for'
  )
  t.absent(tags(made).includes('error'))
})

test('make - a link needs a destination, and a release folder is not rebuilt', async (t) => {
  const config = await project(t)

  const kept = await ops(new Repo(config).make(`git+pear://${ID}/thing`))
  t.ok(
    first(kept, 'error').message.includes('nothing would be kept'),
    'a link is only cloned in order to install it, so it needs a destination'
  )

  const folder = path.join(config.root, 'deployment')
  fs.mkdirSync(path.join(folder, 'by-arch'), { recursive: true })

  const already = await ops(new Repo(config).make(folder))
  t.ok(
    first(already, 'error').message.includes('already a deployment folder'),
    'and a release folder can only be placed, never made'
  )

  const empty = path.join(config.root, 'nothing')
  fs.mkdirSync(empty, { recursive: true })

  const bare = await ops(new Repo(config).make(empty))
  t.ok(first(bare, 'error').message.includes('nothing to build here'))
})

test('lifecycle - resolveMet and resolveUnmet have to be command strings', async (t) => {
  const config = await project(t)

  t.exception(
    () => new Repo({ ...config, lifecycle: { resolveUnmet: () => {} } }),
    /is a command/,
    'resolveUnmet runs in a shell, so a function is refused'
  )

  t.exception(
    () => new Repo({ ...config, lifecycle: { resolveMet: 12 } }),
    /lifecycle\.resolveMet/,
    'and the error names the key it was given on'
  )

  const repo = new Repo({ ...config, lifecycle: { resolveMet: '  npm install  ' } })

  t.is(repo._met, 'npm install', 'a command string is trimmed')
  t.is(repo._unmet, false, 'and unset means no command')

  await repo.close()
})

test('install - builds a project path, but places a release folder as it is', async (t) => {
  const config = await project(t, { lifecycle: { make: 'node -e "0"', release: false } })

  const built = await ops(new Repo(config).install(config.root))

  t.is(first(built, 'script').command, 'node -e "0"', 'a project path runs the make step')

  const folder = path.join(config.root, 'out', 'release')
  fs.mkdirSync(path.join(folder, 'by-arch'), { recursive: true })

  const placed = await ops(new Repo(config).install(folder))

  t.absent(tags(placed).includes('script'), 'a release folder is placed without being built')
  t.ok(tags(placed).includes('installing'), 'it goes straight to installing')
})

const TREES = path.join(__dirname, 'fixtures', 'trees')

function reader(name) {
  const dir = path.join(TREES, name)

  return function read(dep, spec) {
    const file = path.join(dir, 'deps', dep + '.json')
    if (fs.existsSync(file) === false) return null

    const found = JSON.parse(fs.readFileSync(file, 'utf8'))
    const pin = /pear\/(\d+\.\d+)\./.exec(spec)

    return pin === null ? found : { ...found, id: pin[1] }
  }
}

function tree(name) {
  return JSON.parse(fs.readFileSync(path.join(TREES, name, 'package.json'), 'utf8'))
}

test('tree - survey() splits dependencies into pear links and the rest', (t) => {
  t.alike(
    survey(tree('mixed')).unmet.map((dep) => dep.name),
    ['b4a'],
    'a registry dependency is unmet'
  )
  t.is(survey(tree('mixed')).pear.length, 1)
  t.is(survey(tree('mixed')).total, 2)
  t.is(survey(tree('pure')).unmet.length, 0)
  t.is(survey({}).total, 0, 'a manifest with no dependencies surveys empty')

  t.ok(isPear(`git+file://pear/${ID}/repo`), "npm's git+file://pear/ spelling")
  t.ok(isPear(`git+pear://${ID}/repo`))
  t.ok(isPear(`pear://${ID}`))
  t.absent(isPear('^1.9.0'))
  t.absent(isPear('github:holepunchto/thing'))
  t.absent(isPear('file:../thing'))
})

test('tree - survey() reads each dependency with the link grammar', (t) => {
  const found = survey(tree('mixed'))

  t.is(found.pear[0].entry.scheme, 'repo', 'a git+file://pear/ spec reads as a repo link')
  t.is(
    found.pear[0].entry.address,
    'git+pear://btqgst8y8h1muuj9aqgtubgzgpsucefduouahtby56kizojnuaro/alpha',
    'and is normalized to git+pear://'
  )
  t.is(found.unmet[0].entry.scheme, 'npm', 'a semver range is an npm dependency')

  t.is(
    survey({ dependencies: { thing: 'github:holepunchto/thing' } }).unmet[0].entry.scheme,
    'foreign',
    'a spec pear-repo cannot read is foreign, not an error'
  )

  t.is(survey({ dependencies: { thing: '' } }).unmet.length, 1, 'and an empty spec is unmet too')

  t.is(
    survey({ dependencies: { pear: '^3.7.0' } }).unmet[0].entry.scheme,
    'npm',
    'the host shorthand is a toolchain rule: a dependency named pear is an npm package'
  )
})

test('tree - plan() hoists a shared dependency when the versions agree', async (t) => {
  const planned = await plan(tree('pure'), { read: reader('pure') })

  t.ok(planned.pure)
  t.alike(planned.unmet, [])
  t.alike(
    planned.layout.map((dep) => dep.name).sort(),
    ['alpha', 'beta', 'shared'],
    'two levels, three packages'
  )
  t.alike(planned.nested, [], 'alpha and beta ask for the same shared, so one copy hoists')
})

test('tree - plan() nests the second copy when the versions disagree', async (t) => {
  const planned = await plan(tree('conflict'), { read: reader('conflict') })

  t.ok(planned.pure)
  t.alike(
    planned.layout.map((dep) => dep.name).sort(),
    ['alpha', 'beta', 'shared'],
    'one copy hoists'
  )
  t.is(planned.nested.length, 1, 'and the second copy nests')
  t.is(planned.nested[0].name, 'shared')
  t.ok(planned.nested[0].under, 'under the parent that asked for it')
  t.not(planned.nested[0].id, planned.layout.find((dep) => dep.name === 'shared').id)
})

test('tree - plan() stops at the first dependency npm has to resolve', async (t) => {
  const shallow = await plan(tree('mixed'), { read: reader('mixed') })

  t.absent(shallow.pure)
  t.is(shallow.layout, null, 'no layout is returned, so nothing is half planned')
  t.alike(
    shallow.unmet.map((dep) => dep.name),
    ['b4a'],
    'the top level answers it, with no manifests read'
  )

  const buried = await plan(tree('deep'), { read: reader('deep') })

  t.absent(buried.pure, 'an unmet dependency two levels down counts the same')
  t.alike(
    buried.unmet.map((dep) => `${dep.under}/${dep.name}`),
    ['gamma/streamx']
  )
  t.is(buried.layout, null)
})

test('tree - plan() terminates on a dependency cycle', async (t) => {
  const planned = await plan(tree('cyclic'), { read: reader('cyclic') })

  t.ok(planned.pure)
  t.alike(planned.layout.map((dep) => dep.name).sort(), ['alpha', 'beta'])
})

test('tree - a dependency that cannot be read is listed unmet, not thrown', async (t) => {
  const planned = await plan(
    { dependencies: { missing: `git+pear://${ID}/missing` } },
    { read: () => null }
  )

  t.absent(planned.pure)
  t.is(planned.unmet.length, 1)
  t.is(planned.unmet[0].reason, 'could not be read')
})

test('index - the package layout, its exports and its dependencies', (t) => {
  const root = path.join(__dirname, '..')
  const requires = (name) =>
    [
      ...fs.readFileSync(path.join(root, name), 'utf8').matchAll(/require\(['"]([^'"]*)['"]\)/g)
    ].map((hit) => hit[1])

  const lib = fs
    .readdirSync(path.join(root, 'lib'))
    .filter((name) => name.endsWith('.js'))
    .sort()

  t.alike(
    fs.readdirSync(root).filter((name) => name.endsWith('.js')),
    ['index.js'],
    'one file at the root: the class is the package'
  )

  t.alike(
    lib,
    ['constants.js', 'errors.js', 'place.js', 'spawn.js', 'updater.js', 'versions.js'],
    'constants, errors, place, spawn, updater, versions'
  )

  t.alike(
    require('../package.json').files,
    ['package.json', 'index.js', 'lib'],
    'and all of them are published'
  )

  const files = ['index.js', ...lib.map((name) => path.join('lib', name))]
  const external = files.flatMap(requires).filter((name) => name.startsWith('.') === false)

  t.absent(external.includes('bare-build'), external.sort().join(' '))
  t.absent(external.includes('pear-runtime'), 'and not the platform runtime')
  t.ok(requires('index.js').includes('hyperdrive'), 'a drive is read with hyperdrive')
  t.ok(requires('index.js').includes('ready-resource'), 'and it is a ReadyResource')
  t.ok(requires('index.js').includes('pear-link'), 'links are parsed by pear-link, not here')
  t.ok(
    requires('index.js').includes('pear-install'),
    'a pear:// link is placed by pear-install, on the store and swarm this repo owns'
  )
  t.ok(requires('index.js').includes('pear-build'), 'a release is built by pear-build, in process')
  t.ok(requires('index.js').includes('pear-opstream'), 'and every method returns a pear-opstream')
  t.absent(
    requires('lib/updater.js').includes('pear-repo'),
    'the updater takes a repo rather than requiring pear-repo itself'
  )

  t.alike(
    requires('lib/errors.js').filter((name) => name.startsWith('.') === false),
    ['pear-errors'],
    'the error codes are pear-errors codes, and nothing else comes into writing one'
  )

  t.alike(
    Object.keys(Repo).sort(),
    [
      'Error',
      'HOSTS',
      'Updater',
      'advice',
      'assertHost',
      'current',
      'declared',
      'describe',
      'fits',
      'isLink',
      'isPear',
      'linked',
      'matches',
      'parse',
      'plan',
      'prompt',
      'reentered',
      'remedy',
      'survey',
      'terminal'
    ],
    'the helpers are statics on the class'
  )

  t.alike(
    Object.getOwnPropertyNames(Repo.prototype)
      .filter((name) => name.startsWith('_') === false)
      .sort(),
    ['constructor', 'install', 'make', 'release', 'remote', 'resolve'],
    'the public methods: resolve, make, release, install and remote'
  )

  const body = fs.readFileSync(path.join(root, 'index.js'), 'utf8')

  t.ok(body.includes('extends ReadyResource'), 'open and close come from ReadyResource')
  t.ok(
    /^  async _close\(\)/m.test(body),
    'only _close is implemented: there is nothing to open eagerly'
  )
  t.absent(/^  (static )?run\(/m.test(body), 'and there is no run() on it')
})

test('index - Repo.Updater takes a repo, and a repo holds no updater', async (t) => {
  const config = await project(t)
  const link = `git+pear://${ID}/gear`
  const repo = new Repo({ ...config, dir: await tmp(t) })

  t.absent('updater' in repo, 'a repo has no updater property')
  t.absent(repo.opts.upgrade, 'and upgrade is not a repo option')

  const remote = remoting(repo)

  const updater = new Repo.Updater({ repo, dir: repo.dir, upgrade: link, name: 'Gear' })

  t.is(updater.repo, repo, 'the updater keeps the repo it was passed')
  t.is(updater.repository, 'gear', 'and the repository name from the link')

  await repo.ready()
  t.absent(updater.opened, 'readying the repo does not ready the updater')

  await updater.ready()
  t.ok(updater.opened, 'the caller readies the updater')
  t.is(updater.remote, remote, 'and it watches the remote the repo opened for that link')

  await updater.close()
  await repo.close()

  t.ok(updater.closed)
})

const errors = require('../lib/errors.js')
const Place = require('../lib/place.js')
const Versions = require('../lib/versions.js')
const spawn = require('../lib/spawn.js')
const proc = require('process')

test('errors - the text helpers write their own message', (t) => {
  const npm = parse('npm', 'npm:#semver:^1.0.0')
  const host = parse('git', 'host:#semver:>=2')
  const repo = parse('tool', `git+pear://${ID}/tool`)

  t.is(describe(host), 'the machine')
  t.ok(describe(npm).includes('the npm registry'))
  t.is(describe(repo), repo.address)

  t.is(remedy(host, '1.0.0'), null, 'a host tool has no install command')
  t.is(advice(host, '1.0.0', true), '', 'so there is no advice for it')
  t.is(advice(npm, null, true), '', 'no version read means no advice')
  t.is(advice(npm, '1.2.3', false), '', 'and a version outside the range gives none')
  t.ok(advice(npm, '1.2.3', true).includes('npm i -g npm@1.2.3'))

  t.ok(errors.gipMissing('git-remote-git+pear', 'why').includes('pear install pear://'))
  t.ok(errors.npmrc('.npmrc', 'git', 'git+pear', undefined).includes('needs "git=git+pear"'))
  t.ok(errors.npmrc('.npmrc', 'git', 'git+pear', 'git').includes('not "git=git"'))
  t.ok(errors.npmrcMissing('.npmrc', 'git', 'git+pear').includes('does not exist'))
})

test('errors - every code thrown is a pear error code, and carries its facts', (t) => {
  const root = path.join(__dirname, '..')
  const files = ['index.js', 'lib/place.js', 'lib/versions.js', 'lib/updater.js', 'lib/spawn.js']
  const thrown = new Set()
  const sites = []
  const bare = []

  const handed = (source, from) => {
    let depth = 0

    for (let at = from; at < source.length; at++) {
      if (source[at] === '(') depth++
      else if (source[at] === ')' && --depth === 0) return source.slice(from, at)
    }

    return ''
  }

  for (const name of files) {
    const source = fs.readFileSync(path.join(root, name), 'utf8')

    for (const hit of source.matchAll(/throw (ERR_[A-Z_]+)\(/g)) {
      const where = `${name}:${source.slice(0, hit.index).split('\n').length}`

      thrown.add(hit[1])
      sites.push(where)

      if (/,\s*\{/.test(handed(source, hit.index + hit[0].length - 1)) === false) {
        bare.push(where)
      }
    }
  }

  t.is(sites.length, 33, 'every throw in the package is accounted for')
  t.ok(thrown.size > 0, `${thrown.size} codes are thrown`)
  t.alike(
    [...thrown].filter((code) => errors.known().includes(code) === false),
    [],
    'and every one of them is known to pear-errors or to this package'
  )
  t.alike(bare, [], 'every throw hands over what it knows as info')

  t.ok(errors.known().includes('ERR_DECLINED'), 'the codes this package adds are its own')
  t.ok(errors.known().includes('ERR_NOT_FOUND'), 'and the core ones come with them')

  const declined = errors.ERR_DECLINED('Declined: npm i')

  t.ok(declined instanceof Error, 'an error is an Error')
  t.is(declined.code, 'ERR_DECLINED', 'and says which code it is')
  t.is(declined.name, declined.code)
  t.is(declined.message, 'Declined: npm i')
  t.is(errors.ERR_UNSATISFIED('x').code, 'ERR_UNSATISFIED')
  t.is(errors.ERR_STEP_MISSING('x').code, 'ERR_STEP_MISSING')
  t.is(errors.ERR_STEP_REENTERED('x').code, 'ERR_STEP_REENTERED')
  t.is(errors.ERR_NOT_FOUND('x').code, 'ERR_NOT_FOUND', 'a core code is thrown the same way')

  t.exception(() => assertHost('nope'), /Known hosts/, 'an unsupported host names the known ones')
  t.exception(() => parse('t', 'host:name'), /cannot read as a link/, 'host: takes only a range')
})

test('spawn - which(), need(), capture(), output(), run() and shell()', async (t) => {
  t.is(spawn.which('definitely-not-a-binary-here'), null, 'a binary that is not on PATH is null')
  t.ok(spawn.which('node'), 'one that is returns its path')
  t.is(spawn.which('node'), spawn.which('node'), 'and a hit is cached')

  t.exception(() => spawn.need('definitely-not-a-binary-here', 'why'), /not on PATH/)
  t.ok(spawn.need('node', 'why'))

  const probe = spawn.capture('node', ['-e', 'process.stdout.write("hi")'])

  t.is(probe.status, 0)
  t.is(probe.stdout, 'hi')

  const gone = spawn.capture('definitely-not-a-binary-here', [])

  t.ok(gone.error, 'a missing binary comes back as an error, not a throw')

  const read = await spawn.output('node', ['-e', 'process.stdout.write("out")'])

  t.is(read.stdout, 'out')

  await t.exception(
    spawn.run('node', ['-e', 'process.exit(3)'], { inherit: false }),
    /exited with code 3/
  )

  const chunks = []

  await spawn.shell('node -e "process.stdout.write(\'piped\')"', {
    inherit: false,
    onOutput: (chunk) => chunks.push(chunk.toString())
  })

  t.ok(chunks.join('').includes('piped'), 'onOutput receives the output')
  t.is(typeof spawn.terminal(), 'boolean', 'terminal() answers true or false')
})

test('install - folder() places a release into the directory given', async (t) => {
  const root = await tmp(t)
  const to = await tmp(t)
  const host = current()
  const apps = path.join(root, 'by-arch', host, 'app')

  const ext = host.startsWith('darwin') ? '.app' : host.startsWith('win32') ? '.msix' : '.AppImage'
  const container = 'gear' + ext

  const build = () => {
    fs.mkdirSync(apps, { recursive: true })
    fs.writeFileSync(path.join(apps, 'gear'), '#!/bin/sh\necho gear\n')
    fs.writeFileSync(path.join(apps, container), 'container')
  }

  build()
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'gear', version: '1.0.0', bin: { gear: 'cli.js' } })
  )

  const pushed = []
  const install = new Place({
    to,
    scratch: path.join(root, 'scratch'),
    push: (tag, data) => pushed.push([tag, data])
  })

  const placed = install.folder(root, host)

  t.is(placed.installed, 2, 'both the bin and the app container are placed')
  t.ok(fs.existsSync(path.join(to, 'gear')), 'in the directory asked for')
  t.ok(fs.existsSync(path.join(to, container)), 'with the container beside it')
  t.is(
    (fs.statSync(path.join(to, 'gear')).mode & 0o777).toString(8),
    '755',
    'and the bin is executable'
  )
  t.alike(
    pushed.map(([tag]) => tag),
    ['app', 'app', 'placed'],
    'an app op per file, then the placed tally'
  )

  build() // the files were moved out, so rebuild them for the second run

  t.exception(() => install.folder(root, host), /Refusing to overwrite|Already installed/)
  t.exception(() => install.folder(root, 'linux-arm64'), /nothing built for linux-arm64/)
  t.exception(() => new Place({ to }).folder(to, host), /Could not read/)

  t.alike(Place.hosts(root), [host], 'hosts() lists the by-arch entries')
  t.alike(Place.hosts(to), [], 'and nothing for a folder with no by-arch')
})

test('install - a missing app, an unreadable manifest, and destination paths', async (t) => {
  const root = await tmp(t)
  const to = await tmp(t)
  const host = current()
  const apps = path.join(root, 'by-arch', host, 'app')

  fs.mkdirSync(apps, { recursive: true })
  fs.writeFileSync(path.join(apps, '.DS_Store'), 'x')
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'gear', bin: 'cli.js' }))

  t.exception(() => new Place({ to }).folder(root, host), /Not found for/)

  fs.writeFileSync(path.join(root, 'package.json'), '{ not json')

  t.exception(() => new Place({ to }).folder(root, host), /Could not read/)

  const install = new Place({ to: null })

  t.ok(
    install._app('Gear.app', '/home').includes('Gear.app'),
    '_app() returns the application directory for this OS'
  )
  t.ok(
    install._programs('/home').includes('Programs'),
    'and _programs() the Windows Programs directory'
  )
  t.is(install._msix('gear'), false, 'an msix powershell cannot find counts as not installed')

  const named = new Place({ to }).folder
  t.is(typeof named, 'function')
})

test('install - an .msix is copied with its .cer, and an .exe adds its directory to PATH', async (t) => {
  const root = await tmp(t)
  const to = await tmp(t)
  const from = path.join(root, 'Gear.msix')

  fs.writeFileSync(from, 'package')
  fs.writeFileSync(path.join(root, 'Gear.cer'), 'certificate')

  const install = new Place({ to })
  const paths = new Set()

  install._install(from, { dest: path.join(to, 'Gear.msix'), ext: '.msix', bin: false }, paths)

  t.ok(fs.existsSync(path.join(to, 'Gear.msix')), 'the package is placed')
  t.ok(fs.existsSync(path.join(to, 'Gear.cer')), 'and the certificate with it')

  const exe = path.join(root, 'gear.exe')

  fs.writeFileSync(exe, 'binary')
  install._install(exe, { dest: path.join(to, 'gear.exe'), ext: '.exe', bin: false }, paths)

  t.ok(paths.has(to), 'an exe adds its directory to the PATH set')

  install._install(
    path.join(root, 'gone'),
    { dest: path.join(to, 'gone'), ext: '', bin: false },
    paths
  )

  t.absent(fs.existsSync(path.join(to, 'gone')), 'and a source that does not exist is skipped')
})

test('install - PEAR_REPO_NO_PATH=1 leaves PATH alone', async (t) => {
  const to = await tmp(t)
  const pushed = []
  const install = new Place({ to, push: (tag, data) => pushed.push([tag, data]) })

  proc.env.PEAR_REPO_NO_PATH = '1'

  install._path(to)

  t.alike(pushed, [], 'no profile is written and no op is pushed')

  proc.env.PEAR_REPO_NO_PATH = '0'
})

async function repository(t, tags = ['v1.0.0', 'v1.2.0', 'not-a-version']) {
  const dir = await tmp(t)
  const git = (...args) => spawn.capture('git', ['-C', dir, ...args])

  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'test')
  fs.writeFileSync(path.join(dir, 'file.txt'), 'one')
  git('add', '.')
  git('commit', '-qm', 'one')

  for (const tag of tags) git('tag', tag)

  return dir
}

test('versions - host(), installed(), global() and the range helpers', (t) => {
  t.is(
    Versions.host('definitely-not-a-binary-here'),
    null,
    'a binary that is not there has no version'
  )
  t.ok(/^\d+\.\d+\.\d+/.test(Versions.host('npm')), 'npm --version is read')
  t.ok(Versions.host('git'), 'and a version is picked out of git --version')

  t.alike(Versions.installed(parse('git', 'host:#semver:>=2')).from, 'host')
  t.is(Versions.installed(parse('definitely-not-here', '^1.0.0')).version, null)
  t.is(Versions.installed(parse('definitely-not-here', '^1.0.0')).from, null)
  t.is(
    Versions.global('definitely-not-a-package-here'),
    null,
    'a package npm has not installed globally is null'
  )

  t.ok(Versions.git('/some/path'), 'a plain address needs git and no helper')
  t.is(Versions.isRange('^1.0.0'), true)
  t.is(Versions.isRange('not a range'), false)
  t.is(Versions.matches('1.0.0', null), true, 'no range means no constraint')
  t.is(Versions.fits('1.0.0', 'garbage'), null, 'fits() answers null for a range it cannot parse')
  t.exception(() => Versions.matches('1.0.0', 'garbage'), /Invalid toolchain range/)
})

test('versions - tag(), commit() and resolve() read a git repository', async (t) => {
  const dir = await repository(t)
  const versions = new Versions({ drive: () => Promise.resolve('9.9.9') })

  const best = await versions.tag('thing', dir, null)

  t.is(best.version, '1.2.0', 'the newest release tag wins')
  t.is(best.tag, 'v1.2.0', 'and the tag text is kept as written')

  const ranged = await versions.tag('thing', dir, '^1.0.0')

  t.is(ranged.version, '1.2.0', 'a range picks the newest tag inside it')

  await t.exception(versions.tag('thing', dir, '^9.0.0'), /no release tag satisfying/)
  await t.exception(versions.tag('thing', dir, '^9.0.0', '0.42'), /pinned to 0.42/)
  await t.exception(versions.tag('thing', '/not/a/repo', null), /Could not list tags/)

  const commit = await versions.commit('thing', dir, 'main')

  t.is(commit.length, 40, 'a branch resolves to the commit it points at')

  await t.exception(versions.commit('thing', dir, 'nope'), /no branch or tag named nope/)

  const resolved = await versions.resolve('thing', {
    git: true,
    address: dir,
    key: null,
    semver: null,
    ref: null,
    pin: null
  })

  t.is(resolved.id, '1.2.0', 'resolve() picks the newest tag')
  t.is(resolved.ref, 'v1.2.0')

  const reffed = await versions.resolve('thing', {
    git: true,
    address: dir,
    key: null,
    semver: null,
    ref: 'main',
    pin: null
  })

  t.ok(reffed.id.startsWith('main-'), 'a ref resolves to that ref and the commit under it')

  const pinned = await versions.resolve('thing', {
    git: true,
    address: dir,
    key: null,
    semver: null,
    ref: null,
    pin: '0.42'
  })

  t.is(pinned.id, '0.42', 'a pin with no range resolves to the pin')

  await t.exception(
    versions.offers(parse('thing', `git+pear://${ID}/thing`)),
    /no release tag found/,
    'a repo entry with no release tag errors'
  )
})

test('versions - offers() and resolve() read the version off a drive', async (t) => {
  const asked = []
  const versions = new Versions({
    drive: (key, address) => {
      asked.push(address)
      return Promise.resolve('3.8.0')
    }
  })

  t.is(await versions.offers(parse('pear', PEAR)), '3.8.0', 'the version comes off the drive')
  t.is(asked.length, 1, 'and the drive was read once')

  const resolved = await versions.resolve('pear', {
    git: false,
    address: KEY,
    key: z32.decode(DRIVE),
    semver: null,
    ref: null,
    pin: null
  })

  t.is(resolved.id, '3.8.0')

  await t.exception(
    versions.resolve('pear', {
      git: false,
      address: KEY,
      key: z32.decode(DRIVE),
      semver: '^4.0.0',
      ref: null,
      pin: null
    }),
    /does not satisfy/
  )

  const empty = new Versions({ drive: () => Promise.resolve(null) })
  const unversioned = await empty.resolve('pear', {
    git: false,
    address: KEY,
    key: z32.decode(DRIVE),
    semver: null,
    ref: null,
    pin: null
  })

  t.is(unversioned.id, 'unversioned', 'a drive with no version resolves to unversioned')
  t.is(await versions.offers(parse('git', 'host:#semver:>=2')), null, 'a host entry offers nothing')
  t.is(
    await versions.gip('git+pear://nope/thing'),
    null,
    'and gip answers null for a link it cannot resolve'
  )
})

const { once } = require('bare-events')

function remoted(refs = [], length = 7) {
  const listeners = []

  return {
    key: z32.decode(ID),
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
  const { ops: emitted = [], writes = {} } = opts
  const calls = []

  return {
    calls,
    repo: {
      remote: () => Promise.resolve(opts.remote ?? remoted()),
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

test('updater - a tag newer than this build is built and swapped in', async (t) => {
  const dir = await tmp(t)
  const app = path.join(await tmp(t), 'Gear.app')
  const link = `git+pear://${ID}/gear`
  const remote = remoted([
    'refs/tags/v1.0.0',
    'refs/tags/v2.0.0',
    'refs/tags/junk',
    'refs/heads/main'
  ])

  fs.writeFileSync(app, 'this build')

  const { repo, calls } = making(t, {
    remote,
    ops: [
      { tag: 'output', data: { chunk: 'building' } },
      { tag: 'compiling', data: { host: current() } }
    ],
    writes: { 'Gear.app': 'the next build', 'package.json': JSON.stringify({ version: '2.0.0' }) }
  })

  const updater = new Repo.Updater({
    repo,
    dir,
    upgrade: link,
    name: 'Gear.app',
    version: '1.0.0',
    app,
    delay: 1000
  })

  const seen = []

  updater.on('updated', (data) => seen.push(['updated', data]))
  updater.on('building', (data) => seen.push(['building', data]))
  updater.on('build-output', (data) => seen.push(['build-output', data]))
  updater.on('build-progress', (data) => seen.push(['build-progress', data]))
  updater.on('built', (data) => seen.push(['built', data]))

  await updater.ready()
  await once(updater, 'updated')

  t.is(updater.release.tag, 'v2.0.0', 'the newest semver tag, with its v')
  t.is(updater.release.version, '2.0.0', 'the version comes from the tag')
  t.is(
    updater.release.link,
    `git+pear://0.7.${ID}/gear`,
    'and the link is pinned to the fork and length it was read at'
  )
  t.is(updater.tag, 'v2.0.0')
  t.ok(updater.updated)

  await updater.applyUpdate()

  t.alike(
    calls.map(({ link: at, ref }) => ({ at, ref })),
    [{ at: updater.release.link, ref: 'v2.0.0' }],
    'the repo builds the pinned link at the ref of the release'
  )
  t.is(fs.readFileSync(app, 'utf8'), 'the next build', 'and the build replaces the running app')
  t.is(updater.nextVersion, '2.0.0', 'the next version is read out of the build')
  t.absent(fs.existsSync(updater.next), 'and the build directory is cleared away')
  t.alike(
    seen.map(([tag]) => tag),
    ['updated', 'building', 'build-output', 'build-progress', 'built', 'build-progress'],
    'every step emits, with the swap last'
  )

  await updater.applyUpdate()

  t.is(calls.length, 1, 'and an update already applied is not applied twice')

  await updater.close()
})

test('updater - when no update is offered', async (t) => {
  const dir = await tmp(t)
  const link = `git+pear://${ID}/gear`

  const off = new Repo.Updater({
    ...(making(t).repo && { repo: making(t).repo }),
    dir,
    upgrade: link,
    name: 'Gear.app',
    updates: false,
    app: path.join(dir, 'Gear.app')
  })

  await off.ready()
  await off.applyUpdate()

  t.is(off.release, null, 'updates: false watches nothing and builds nothing')
  await off.close()

  const source = new Repo.Updater({
    repo: making(t).repo,
    dir,
    upgrade: link,
    name: 'Gear.app',
    version: '1.0.0'
  })

  await source.ready()

  t.is(source.bundled, false, 'no app means a source checkout')
  await source.applyUpdate()
  t.is(source.release, null, 'so nothing is watched')
  await source.close()

  const older = new Repo.Updater({
    repo: making(t, { remote: remoted(['refs/tags/v1.0.0']) }).repo,
    dir,
    upgrade: link,
    name: 'Gear.app',
    version: '2.0.0',
    app: path.join(dir, 'Gear.app')
  })

  await older.ready()
  await older._updating

  t.is(older.release, null, 'a tag at or below this build is no update')
  await older.close()

  const skipped = new Repo.Updater({
    repo: making(t, { remote: remoted(['refs/tags/v9.0.0']) }).repo,
    dir,
    upgrade: link,
    name: 'Gear.app',
    version: '1.0.0',
    app: path.join(dir, 'Gear.app'),
    skipUpdate: () => true
  })

  await skipped.ready()
  await skipped._updating

  t.is(skipped.release, null, 'and skipUpdate() holds a release back')
  await skipped.close()

  const none = new Repo.Updater({
    repo: making(t, { remote: remoted(['refs/heads/main']) }).repo,
    dir,
    upgrade: link,
    name: 'Gear.app',
    version: '1.0.0',
    app: path.join(dir, 'Gear.app')
  })

  await none.ready()
  await none._updating

  t.is(none.tag, null, 'a repository with no release tag has nothing to offer')
  await none.close()
})

test('updater - an append rechecks the remote, and a failed build stays pending', async (t) => {
  const dir = await tmp(t)
  const link = `git+pear://${ID}/gear`
  const remote = remoted(['refs/tags/v2.0.0'])

  const broken = new Repo.Updater({
    repo: making(t, { remote, ops: [{ tag: 'error', data: { message: 'the build broke' } }] }).repo,
    dir,
    upgrade: link,
    name: 'Gear.app',
    version: '1.0.0',
    app: path.join(dir, 'Gear.app'),
    delay: 1000
  })

  await broken.ready()
  await once(broken, 'updated')

  const scheduled = once(broken, 'update-scheduled')

  remote.core.emit('append')

  t.ok(await scheduled, 'an append on the remote schedules another check')

  // the check runs on a timer, which fires more or less immediately here
  await new Promise((resolve) => setTimeout(resolve, 50))

  t.ok(broken.release, 'and the check finds the release')

  await t.exception(broken.applyUpdate(), /the build broke/)

  t.is(broken.applied, false, 'a build that failed leaves the release pending')
  t.ok(broken.release, 'and the release is still there to retry')

  await broken.close()

  const empty = new Repo.Updater({
    repo: making(t, { remote: remoted(['refs/tags/v2.0.0']) }).repo,
    dir,
    upgrade: link,
    name: 'Gear.app',
    version: '1.0.0',
    app: path.join(dir, 'Gear.app')
  })

  await empty.ready()
  await once(empty, 'updated')
  await t.exception(
    empty.applyUpdate(),
    /no such file or directory/,
    'with nothing built there is nothing to swap in'
  )
  await empty.close()
})

test('updater - the upgrade link and the required options are checked', async (t) => {
  const dir = await tmp(t)

  const unreachable = new Repo.Updater({
    repo: { remote: () => Promise.reject(new Error('no store for it')) },
    dir,
    upgrade: `git+pear://${ID}/gear`,
    name: 'Gear.app'
  })

  await t.exception(unreachable.ready(), /no store for it/, 'a remote it cannot open is an error')

  t.exception(
    () => new Repo.Updater({ repo: making(t).repo, dir, upgrade: `pear://${DRIVE}`, name: 'G' }),
    /must be a git\+pear/
  )

  t.exception(
    () => new Repo.Updater({ repo: making(t).repo, dir, upgrade: `git+pear://${ID}`, name: 'G' }),
    /must include a repository name/
  )

  t.exception(() => new Repo.Updater({ dir, upgrade: `git+pear://${ID}/g`, name: 'G' }), /repo/)
  t.exception(() => new Repo.Updater({ repo: {}, upgrade: `git+pear://${ID}/g`, name: 'G' }), /dir/)
  t.exception(() => new Repo.Updater({ repo: {}, dir, name: 'G' }), /upgrade/)
  t.exception(() => new Repo.Updater({ repo: {}, dir, upgrade: `git+pear://${ID}/g` }), /name/)
})

const createTestnet = require('hyperdht/testnet')
const Corestore = require('corestore')
const Hyperswarm = require('hyperswarm')
const Hyperdrive = require('hyperdrive')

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

test('drive - install() places an app from a pear:// link', { timeout: 180000 }, async (t) => {
  const host = current()
  const { bootstrap, key } = await served(t, {
    '/package.json': JSON.stringify({ name: 'gear', version: '3.9.0', bin: { gear: 'cli.js' } }),
    [`/by-arch/${host}/app/gear`]: '#!/bin/sh\necho gear\n'
  })

  const to = await tmp(t)
  const repo = new Repo({ ...(await project(t)), dir: await tmp(t), bootstrap })
  const placed = await ops(repo.install(`pear://${key}`, { to }))

  t.absent(tags(placed).includes('error'), tags(placed).join(' '))
  t.ok(tags(placed).includes('installing'), 'the link is installed as an app')
  t.ok(tags(placed).includes('app'), 'and pear-install reports each app it placed')
  t.ok(fs.existsSync(path.join(to, 'gear')), 'which is on disk afterwards')

  t.ok(repo.store, 'the repo opened a store')
  t.ok(repo.swarm, 'and a swarm')

  await repo.close()
})

test(
  'drive - a toolchain entry reads its version off the drive',
  { timeout: 180000 },
  async (t) => {
    const { bootstrap, key } = await served(t, {
      '/package.json': JSON.stringify({ name: 'pear', version: '3.9.0' })
    })

    const config = await project(t, { toolchain: { pear: `pear://${key}#semver:^3.0.0` } })
    const repo = new Repo({ ...config, dir: await tmp(t), bootstrap })
    const asked = await ops(repo.resolve())

    t.absent(
      JSON.stringify(asked).includes('3.9.0'),
      'an installed pear in range is answered from PATH, and the drive is left alone'
    )

    await repo.close()

    const high = new Repo({
      ...(await project(t, { toolchain: { pear: `pear://${key}#semver:^3.9.0` } })),
      dir: await tmp(t),
      bootstrap
    })

    const failed = await ops(high.resolve())

    t.ok(
      first(failed, 'error').message.includes('3.9.0'),
      'out of range, the drive is read for a version to name in the remedy'
    )

    await high.close()

    const aliased = new Repo({
      ...(await project(t, { toolchain: { pear: 'pear://keet#semver:^1.0.0' } })),
      dir: await tmp(t),
      bootstrap
    })

    const unread = await ops(aliased.resolve())

    t.ok(
      tags(unread).includes('unresolved') || tags(unread).includes('error'),
      'an alias is not a key, so the drive cannot be read'
    )

    await aliased.close()
  }
)

test(
  'drive - a link nobody serves is reported, and the run goes on',
  { timeout: 60000 },
  async (t) => {
    const testnet = await createTestnet(3, t.teardown)
    const repo = new Repo({
      ...(await project(t, { toolchain: { node: `pear://${DRIVE}#semver:>=999` } })),
      dir: await tmp(t),
      bootstrap: testnet.bootstrap
    })

    const start = Date.now()
    const asked = await ops(repo.resolve())
    const took = Date.now() - start

    t.ok(tags(asked).includes('error'), 'the installed node is out of range, which is the failure')
    t.ok(
      first(asked, 'unresolved').message.includes('has no /package.json'),
      'and the source that could not be asked for a remedy is reported, with what was wrong'
    )
    t.ok(took < 30000, `answered in ${took}ms, rather than waiting out the 30s a drive is given`)

    await repo.close()
  }
)

test('spawn - output() kills a command that outlives its timeout', async (t) => {
  const slow = await spawn.output('node', ['-e', 'setTimeout(() => {}, 30000)'], { timeout: 100 })

  t.is(slow.status, null, 'a command past its timeout is killed, and has no status')
  t.is(spawn.capture('node', ['-e', 'process.exit(2)']).status, 2, 'an exit code is read back')
  t.is(typeof spawn.ask, 'function', 'ask() reads stdin, so only a terminal can answer it')
})

test('versions - offers() reads a repo tag, and registry() asks npm', async (t) => {
  const versions = new Versions({ drive: () => Promise.resolve(null) })
  const dir = await repository(t, ['v1.0.0', 'v3.1.0'])

  const offered = await versions.offers({
    scheme: 'repo',
    name: 'thing',
    tool: 'thing',
    address: dir,
    key: null,
    pin: null,
    range: null
  })

  t.is(offered, '3.1.0', 'a repository entry offers its newest tag')

  t.is(
    await versions.registry('pear-repo-definitely-not-published-here', null),
    null,
    'a package npm does not have offers nothing'
  )

  const real = await versions.registry('b4a', null)

  t.ok(real === null || /^\d+\.\d+\.\d+/.test(real), 'and a package it has offers a version')
})

test('install - a destination that cannot be written, and a file that will not extract', async (t) => {
  const root = await tmp(t)
  const to = path.join(await tmp(t), 'locked')
  const host = current()
  const apps = path.join(root, 'by-arch', host, 'app')

  fs.mkdirSync(apps, { recursive: true })
  fs.writeFileSync(path.join(apps, 'gear'), 'binary')
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'gear', bin: { gear: 'cli.js' } })
  )

  fs.mkdirSync(to)
  fs.chmodSync(to, 0o500)

  t.teardown(() => fs.chmodSync(to, 0o700))

  t.exception(() => new Place({ to }).folder(root, host), /Permission denied|EACCES/)

  const install = new Place({ to: await tmp(t), scratch: await tmp(t) })
  const notAnImage = path.join(root, 'Gear.AppImage')

  fs.writeFileSync(notAnImage, 'not an appimage')

  t.exception(() => install._extract(notAnImage, path.join(root, 'out'), 'gear.desktop'), /extract/)
  t.exception(() => install._desktop(notAnImage, 'gear'), /extract/)
})

test('release - the built-in step collects out/make into a by-arch folder', async (t) => {
  const config = await project(t, { hosts: [...HOSTS, 'android-arm64'] })
  const host = current()
  const made = path.join(config.root, 'out', 'make', host)

  fs.mkdirSync(made, { recursive: true })
  fs.writeFileSync(path.join(made, 'fixture'), '#!/bin/sh\necho fixture\n')

  const released = await ops(new Repo(config).release())

  t.absent(tags(released).includes('error'), tags(released).join(' '))
  t.ok(tags(released).includes('releasing'), 'what is about to be mirrored is reported')
  t.ok(tags(released).includes('released'), 'and so is the finished target')

  const target = first(released, 'released').target
  const landed = path.join(target, 'by-arch', host, 'app', 'fixture')

  t.ok(fs.existsSync(landed), 'the app lands in the by-arch layout')
  t.ok(fs.existsSync(path.join(target, 'package.json')), 'with package.json beside it')

  const refused = await ops(new Repo(config).release({ hosts: ['ios-arm64'] }))

  t.ok(
    first(refused, 'error').message.includes('is not in'),
    'and a host outside config.hosts is refused by name'
  )
})

const { Remote } = require('gip-remote')

test('repo - a store and swarm passed in are not closed by close()', async (t) => {
  t.exception(() => new Repo({ store: {} }), /must pass store if passing swarm/)
  t.exception(() => new Repo({ swarm: {} }), /must pass store if passing swarm/)

  const testnet = await createTestnet(3, t.teardown)
  const store = new Corestore(await tmp(t))
  const swarm = new Hyperswarm({ bootstrap: testnet.bootstrap })

  t.teardown(async () => {
    await swarm.destroy()
    await store.close()
  })

  const dir = await tmp(t)
  const repo = new Repo({ ...(await project(t)), dir, store, swarm })

  await repo.ready()
  await repo.close()

  t.is(repo.store, store, 'the store is still the one passed in')
  t.absent(swarm.destroyed, 'and the swarm it was given is left running')
  t.ok(fs.existsSync(dir), 'and a dir it was given is not removed')
})

test('repo - remote() opens a gip remote once and caches it', { timeout: 180000 }, async (t) => {
  const testnet = await createTestnet(3, t.teardown)
  const store = new Corestore(await tmp(t))
  const swarm = new Hyperswarm({ bootstrap: testnet.bootstrap })
  const remote = new Remote(store.namespace('gear'), 'gear')

  await remote.ready()

  swarm.on('connection', (socket) => store.replicate(socket))
  await swarm.join(remote.discoveryKey, { server: true, client: false }).flushed()

  t.teardown(async () => {
    await swarm.destroy()
    await remote.close()
    await store.close()
  })

  const link = `git+pear://${z32.encode(remote.key)}/gear`
  const repo = new Repo({ ...(await project(t)), dir: await tmp(t), bootstrap: testnet.bootstrap })

  const read = await repo.remote(link)

  t.ok(read.key.equals(remote.key), 'the remote is the repository the link names')
  t.is(await repo.remote(link), read, 'asking twice returns the same remote')
  t.alike(await read.getAllRefs(), [], 'and it has no refs pushed to it yet')

  await repo.close()

  t.is(repo._remotes, null, 'closing the repo closes the remotes it opened')
})

test('repo - a drive needs a key, and its package.json has to parse', async (t) => {
  const repo = new Repo({ ...(await project(t)), dir: await tmp(t) })

  await t.exception(repo._drive(null, 'pear://keet'), /read by key, not by alias/)

  const { bootstrap, key } = await served(t, { '/package.json': 'not json at all' })
  const reading = new Repo({ ...(await project(t)), dir: await tmp(t), bootstrap })

  await t.exception(
    reading._driveVersion(z32.decode(key), `pear://${key}`),
    /package.json that is not JSON/
  )

  await repo.close()
  await reading.close()
})

test('repo - an unparseable project package.json names the file', async (t) => {
  const config = await project(t)

  fs.writeFileSync(path.join(config.root, 'package.json'), '{ not json')

  const broken = await ops(new Repo(config).resolve())

  t.ok(
    first(broken, 'error').message.includes('Could not read'),
    'the error names the file and what was wrong with it'
  )
})

test('survey - isPear() on things that are not links, and plan() with no read()', async (t) => {
  t.is(isPear('file:./local'), false, 'a path is not a pear link')
  t.is(isPear(''), false, 'and neither is an empty spec')
  t.alike(survey({}).unmet, [], 'a manifest with no dependencies surveys empty')
  await t.exception(plan({}, {}), /plan\(\) needs a read/)
})

test('make - a link with no repository name cannot be cloned', async (t) => {
  const config = await project(t)
  const unnamed = await ops(new Repo(config).make(`git+pear://${ID}`, { install: true }))

  t.ok(
    first(unnamed, 'error').message.includes('Could not read a repository name'),
    'the error says the link needs a repository name'
  )
})

test('make - a directory of built binaries is released, then installed', async (t) => {
  const config = await project(t, {}, {}, { bin: { fixture: 'cli.js' } })
  const built = path.join(config.root, current())
  const to = await tmp(t)
  const host = current()

  fs.mkdirSync(built, { recursive: true })
  fs.writeFileSync(path.join(built, 'fixture'), '#!/bin/sh\necho fixture\n')

  const placed = await ops(new Repo(config).make(built, { install: to, hosts: [host] }))

  t.absent(tags(placed).includes('error'), tags(placed).join(' '))
  t.ok(tags(placed).includes('releasing'), 'the directory is released first')
  t.ok(tags(placed).includes('installed'), 'and then installed')
  t.ok(fs.existsSync(path.join(to, 'fixture')), 'in the directory asked for')
})

test('make - a release folder is installed without being rebuilt', async (t) => {
  const config = await project(t)
  const to = await tmp(t)
  const host = current()
  const folder = path.join(config.root, 'release')
  const apps = path.join(folder, 'by-arch', host, 'app')

  fs.mkdirSync(apps, { recursive: true })
  fs.writeFileSync(path.join(apps, 'fixture'), '#!/bin/sh\necho fixture\n')
  fs.writeFileSync(
    path.join(folder, 'package.json'),
    JSON.stringify({ name: 'fixture', version: '1.0.0', bin: { fixture: 'cli.js' } })
  )

  const placed = await ops(new Repo(config).make(folder, { install: to }))

  t.absent(tags(placed).includes('releasing'), 'a release folder needs no releasing')
  t.ok(fs.existsSync(path.join(to, 'fixture')), 'and is installed as it stands')
})

test('make - a project is built, released and installed in one call', async (t) => {
  const host = current()
  const config = await project(
    t,
    {
      lifecycle: {
        make: ({ dir }) => {
          const made = path.join(dir, 'out', 'make', host)
          fs.mkdirSync(made, { recursive: true })
          fs.writeFileSync(path.join(made, 'fixture'), '#!/bin/sh\necho fixture\n')
        }
      }
    },
    {},
    { bin: { fixture: 'cli.js' } }
  )

  const to = await tmp(t)
  const placed = await ops(new Repo(config).make(config.root, { install: to }))

  t.absent(tags(placed).includes('error'), tags(placed).join(' '))
  t.ok(fs.existsSync(path.join(to, 'fixture')), 'what the make step built is what gets installed')
})

test('spawn - ask() reads the answer from the descriptors it is given', async (t) => {
  const dir = await tmp(t)
  const yes = path.join(dir, 'yes')
  const no = path.join(dir, 'no')
  const out = path.join(dir, 'out')

  const shout = path.join(dir, 'shout')
  const enter = path.join(dir, 'enter')
  const silent = path.join(dir, 'silent')

  fs.writeFileSync(yes, 'y\n')
  fs.writeFileSync(no, 'n\n')
  fs.writeFileSync(shout, 'YES')
  fs.writeFileSync(enter, '\n')
  fs.writeFileSync(silent, '')
  fs.writeFileSync(out, '')

  const writing = fs.openSync(out, 'w')
  const reading = (file) => fs.openSync(file, 'r')

  t.is(spawn.ask('Continue?', reading(yes), writing), true, "'y' answers yes")
  t.is(spawn.ask('Continue?', reading(shout), writing), true, 'in any case it is typed in')
  t.is(spawn.ask('Continue?', reading(no), writing), false, 'anything else answers no')
  t.is(spawn.ask('Continue?', reading(enter), writing), false, 'Enter takes the N on offer')

  t.is(
    spawn.ask('Continue?', reading(silent), writing),
    null,
    'and a descriptor with nothing to read is neither'
  )

  const closed = reading(yes)

  fs.closeSync(closed)

  t.is(
    spawn.ask('Continue?', closed, writing),
    null,
    'nor is one that cannot be read at all, however it was going to answer'
  )

  fs.closeSync(writing)

  t.is(
    fs.readFileSync(out, 'utf8'),
    'Continue? [y/N] '.repeat(6),
    'the prompt is written to the output descriptor, every time it is asked'
  )
  t.is(spawn.terminal(9999, 9999), false, 'a descriptor that is not a tty is not a terminal')
})

test('install - the target paths for Windows and for Linux', async (t) => {
  const root = await tmp(t)
  const home = await tmp(t)
  const host = current()
  const apps = path.join(root, 'by-arch', host, 'app')

  fs.mkdirSync(apps, { recursive: true })
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'gear', version: '1.0.0', bin: { gear: 'cli.js' } })
  )

  const windows = new Place({ home, windows: true, mac: false, linux: false })
  const win = windows._targets('gear', { name: 'gear', bin: { gear: 'cli.js' } })

  t.is(win[0].file, 'gear.exe', 'a Windows bin is an .exe')
  t.ok(win[0].dest.includes('Programs'), 'under the Programs directory of this user')
  t.is(win[1].ext, '.msix', 'and the app itself is an .msix')
  t.is(
    windows._app('gear.msix', home),
    null,
    'which Windows installs, so there is no app directory'
  )

  const linux = new Place({ home, linux: true, mac: false, windows: false })

  t.ok(
    linux._app('gear.AppImage', home).endsWith('.local/bin/gear.AppImage'),
    'an AppImage goes in .local/bin'
  )

  fs.mkdirSync(path.join(home, 'Applications'))

  t.ok(
    linux._app('gear.AppImage', home).includes('Applications'),
    'or in ~/Applications when that exists'
  )

  fs.writeFileSync(path.join(apps, 'gear'), 'binary')
  fs.writeFileSync(path.join(apps, 'gear.AppImage'), 'not really an appimage')

  t.exception(
    () => new Place({ home, linux: true, mac: false, scratch: root }).folder(root, host),
    /could not extract/,
    'a Linux AppImage is extracted for the desktop entry inside it'
  )
})

test('install - appends to a shell profile, or sets the Windows user Path', async (t) => {
  const home = await tmp(t)
  const dir = path.join(home, '.local', 'bin')
  const was = proc.env.SHELL

  proc.env.PEAR_REPO_NO_PATH = '0'
  proc.env.SHELL = '/bin/zsh'

  t.teardown(() => {
    proc.env.SHELL = was
  })

  const pushed = []
  const install = new Place({
    home,
    windows: false,
    push: (tag, data) => pushed.push([tag, data]),
    shells: { zsh: ['.testprofile'] }
  })

  install._path(dir)

  const profile = path.join(home, '.testprofile')

  t.ok(
    fs.readFileSync(profile, 'utf8').includes(`export PATH="$PATH:${dir}"`),
    'the export line is added to the profile'
  )
  t.alike(pushed, [['path', { dir }]], 'and a path op is pushed')

  install._path(dir)

  t.is(pushed.length, 1, 'a line already there is not added twice')

  proc.env.SHELL = '/usr/bin/fish'

  const fish = new Place({ home, windows: false, shells: { fish: ['.fishprofile'] } })

  fish._path(dir)

  t.ok(
    fs.readFileSync(path.join(home, '.fishprofile'), 'utf8').includes(`fish_add_path ${dir}`),
    'fish gets fish_add_path instead'
  )

  const windows = new Place({ home, windows: true, push: () => {} })

  t.exception(() => windows._path(dir), /Could not add/, 'a powershell call that fails errors')

  proc.env.PEAR_REPO_NO_PATH = '1'

  const quiet = []

  new Place({ home, windows: false, push: (tag) => quiet.push(tag) })._path(dir)

  t.alike(quiet, [], 'and PEAR_REPO_NO_PATH=1 writes nothing')

  proc.env.PEAR_REPO_NO_PATH = '0'
})

test('install - a Linux AppImage installs its desktop entry and its icons', async (t) => {
  const home = await tmp(t)
  const scratch = await tmp(t)
  const dest = path.join(await tmp(t), 'gear.AppImage')

  // An AppImage extracts itself, so this stub does the same: asked for the
  // desktop entry it leaves a symlink, asked for the file that symlink points
  // at it leaves the file, and asked for the icons it leaves a tree of them.
  fs.writeFileSync(
    dest,
    `#!/bin/sh
case "$2" in
  *usr/share/icons*)
    mkdir -p squashfs-root/usr/share/icons/hicolor/48x48/apps
    printf 'png' > squashfs-root/usr/share/icons/hicolor/48x48/apps/gear.png
    ;;
  *real.desktop)
    mkdir -p squashfs-root
    printf 'Exec=/gone\\nTryExec=/gone\\nName=Gear\\n' > squashfs-root/real.desktop
    ;;
  *gear.desktop)
    mkdir -p squashfs-root
    ln -sf real.desktop squashfs-root/gear.desktop
    ;;
esac
exit 0
`
  )
  fs.chmodSync(dest, 0o755)

  const install = new Place({ home, scratch, linux: true, mac: false, windows: false })

  install._desktop(dest, 'gear')

  const entry = path.join(home, '.local', 'share', 'applications', 'gear.desktop')

  t.ok(fs.existsSync(entry), 'the entry is placed in .local/share/applications')

  const written = fs.readFileSync(entry, 'utf8')

  t.ok(written.includes(`Exec=${dest}`), 'with Exec pointing at the installed app')
  t.ok(written.includes(`TryExec=${dest}`), 'and TryExec with it')
  t.ok(
    fs.existsSync(
      path.join(home, '.local', 'share', 'icons', 'hicolor', '48x48', 'apps', 'gear.png')
    ),
    'and the icons are copied out of the image'
  )
})

test('install - errors when the destination cannot be written', async (t) => {
  const root = await tmp(t)
  const locked = path.join(await tmp(t), 'locked')
  const from = path.join(root, 'gear')

  fs.writeFileSync(from, 'binary')
  fs.mkdirSync(locked)
  fs.chmodSync(locked, 0o500)

  t.teardown(() => fs.chmodSync(locked, 0o700))

  const install = new Place({ to: locked })

  t.exception(
    () =>
      install._install(from, { dest: path.join(locked, 'gear'), ext: '', bin: true }, new Set()),
    /Permission denied/,
    'the error is Permission denied, naming the destination'
  )
})

test('release - a mobile app bundle is collected by its app directory name', async (t) => {
  const config = await project(t, { hosts: ['android-arm64'] })
  const made = path.join(config.root, 'out', 'make', 'android-arm64', 'fixture')

  fs.mkdirSync(made, { recursive: true })
  fs.writeFileSync(path.join(made, 'app.bundle'), 'bundle')

  const released = await ops(new Repo(config).release({ hosts: ['android-arm64'] }))

  t.absent(tags(released).includes('error'), tags(released).join(' '))

  const target = first(released, 'released').target
  const app = path.join(target, 'by-arch', 'android-arm64', 'app', 'fixture')

  t.ok(fs.existsSync(path.join(app, 'app.bundle')), 'the bundle lands under the app directory')
  t.is(
    first(released, 'releasing').apps[0].path,
    made,
    'the app path is the app directory, not the host directory'
  )

  const misnamed = path.join(config.root, 'out', 'make', 'android-arm64', 'gear')

  fs.mkdirSync(misnamed, { recursive: true })

  const refused = await ops(new Repo(config).release({ hosts: ['android-arm64'] }))

  t.ok(
    first(refused, 'error').message.includes('fixture'),
    'and a directory not named after the package is refused, naming the name it needed'
  )
})

test(
  'toolchain - a missing tool errors with an install command that installs it',
  { timeout: 180000 },
  async (t) => {
    const host = current()
    const { bootstrap, key } = await served(t, {
      '/package.json': JSON.stringify({ name: 'gear', version: '3.9.0', bin: { gear: 'cli.js' } }),
      [`/by-arch/${host}/app/gear`]: '#!/bin/sh\necho "gear 3.9.0"\n'
    })

    const link = `pear://${key}`
    const config = await project(t, { toolchain: { gear: `${link}#semver:^3.0.0` } })
    const repo = new Repo({ ...config, dir: await tmp(t), bootstrap })

    t.teardown(() => repo.close())

    const missing = await ops(repo.resolve())
    const why = first(missing, 'error').message

    t.absent(tags(missing).includes('tool'), 'no tool op while the tool is not installed')
    t.ok(why.includes('gear is not installed'), 'the error names the tool and the range it needs')
    t.ok(why.includes('3.9.0'), 'and the version the link holds')

    const remedy = /pear install (\S+)/.exec(why)

    t.ok(remedy, 'and the install command that would fix it')

    const to = await tmp(t)

    proc.env.PEAR_INSTALL_NO_PATH = '1'

    const placed = await ops(repo.install(remedy[1], { to }))

    t.absent(tags(placed).includes('error'), tags(placed).join(' '))
    t.is(first(placed, 'app').version, '3.9.0', 'the version installed is the one the link offered')

    const exe = path.join(to, 'gear')

    t.ok(fs.existsSync(exe), 'the binary is on disk')

    const PATH = proc.env.PATH

    proc.env.PATH = to + path.delimiter + PATH
    t.teardown(() => {
      proc.env.PATH = PATH
    })

    t.alike(
      first(await ops(repo.resolve()), 'tool'),
      { tool: 'gear', version: '3.9.0', from: 'host', link },
      'and with it on PATH the toolchain check passes'
    )
  }
)

test('versions - a gip store travels in the link', (t) => {
  const link = `git+pear://${ID}/tool`

  t.is(Versions.stored(link, null), link, 'no store leaves the link as it is')
  t.is(Versions.stored(link, undefined), link, 'and so does none at all')
  t.is(
    Versions.stored(link, '/tmp/gip'),
    `${link}?storage=%2Ftmp%2Fgip`,
    'a store is a query on it'
  )
  t.is(
    Versions.stored(`${link}?a=1`, '/x'),
    `${link}?a=1&storage=%2Fx`,
    'beside a query already there'
  )
  t.is(Versions.stored(KEY, '/x'), KEY, 'a drive is not read through gip, so it is left alone')
})

test('versions - what npm has installed globally, and what pear says it is', (t) => {
  t.ok(/^\d+\.\d+\.\d+/.test(Versions.global('npm')), 'npm -g lists npm itself')
  t.ok(/^\d+\.\d+\.\d+/.test(Versions.host('pear')), 'and pear versions --json names the platform')
})

test('release - prepare runs first, the config travels, and the target is the one configured', async (t) => {
  const target = await tmp(t)
  const host = current()
  const config = await project(
    t,
    { release: { prepare: 'node record.js', config: 'pear.json', target } },
    {
      'record.js': `require('fs').writeFileSync('prepared.txt', 'ran')`,
      'pear.json': JSON.stringify({ name: 'fixture', type: 'desktop' })
    }
  )

  const made = path.join(config.root, 'out', 'make', host)

  fs.mkdirSync(made, { recursive: true })
  fs.writeFileSync(path.join(made, 'fixture'), '#!/bin/sh\necho fixture\n')

  const released = await ops(new Repo(config).release())

  t.absent(tags(released).includes('error'), tags(released).join(' '))
  t.is(first(released, 'preparing').command, 'node record.js', 'prepare is spawned by pear-repo')
  t.ok(
    tags(released).indexOf('preparing') < tags(released).indexOf('releasing'),
    'before anything is mirrored'
  )
  t.is(fs.readFileSync(path.join(config.root, 'prepared.txt'), 'utf8'), 'ran', 'and it ran')
  t.is(first(released, 'released').target, target, 'the folder goes where release.target says')
  t.alike(
    JSON.parse(fs.readFileSync(path.join(target, 'pear.json'), 'utf8')),
    { name: 'fixture', type: 'desktop' },
    'and the config it names is copied in beside the manifest'
  )
})

test('release - several hosts are collected in one pass', async (t) => {
  const config = await project(t)

  for (const host of ['linux-x64', 'win32-x64']) {
    const made = path.join(config.root, 'out', 'make', host)

    fs.mkdirSync(made, { recursive: true })
    fs.writeFileSync(path.join(made, host === 'win32-x64' ? 'fixture.exe' : 'fixture'), 'binary')
  }

  const released = await ops(new Repo(config).release({ hosts: ['linux-x64', 'win32-x64'] }))
  const target = first(released, 'released').target

  t.absent(tags(released).includes('error'), tags(released).join(' '))
  t.alike(
    first(released, 'releasing').apps.map((app) => app.host),
    ['linux-x64', 'win32-x64'],
    'both hosts are in the one release'
  )
  t.ok(fs.existsSync(path.join(target, 'by-arch', 'linux-x64', 'app', 'fixture')))
  t.ok(fs.existsSync(path.join(target, 'by-arch', 'win32-x64', 'app', 'fixture.exe')))
})

test('install - with no destination a bin goes where this OS keeps them', async (t) => {
  const home = await tmp(t)
  const config = await project(t, { home }, {}, { bin: { fixture: 'cli.js' } })
  const folder = path.join(config.root, 'release')
  const apps = path.join(folder, 'by-arch', current(), 'app')
  const was = proc.env.SHELL

  fs.mkdirSync(apps, { recursive: true })
  fs.writeFileSync(path.join(apps, 'fixture'), '#!/bin/sh\necho fixture\n')
  fs.writeFileSync(
    path.join(folder, 'package.json'),
    JSON.stringify({ name: 'fixture', version: '1.0.0', bin: { fixture: 'cli.js' } })
  )

  proc.env.SHELL = '/bin/zsh'
  t.teardown(() => {
    proc.env.SHELL = was
  })

  const placed = await ops(new Repo(config).install(folder))
  const dir = path.join(home, '.local', 'bin')

  t.absent(tags(placed).includes('error'), tags(placed).join(' '))
  t.is(first(placed, 'app').dest, path.join(dir, 'fixture'), 'the destination is .local/bin of it')
  t.ok(fs.existsSync(path.join(dir, 'fixture')), 'and that is where it lands')
  t.alike(first(placed, 'path'), { dir }, 'which is a directory added to PATH')
  t.ok(
    fs.readFileSync(path.join(home, '.zshrc'), 'utf8').includes(dir),
    'in the profile of the shell this is'
  )
})

test('repo - out is where output and a release go', async (t) => {
  const config = await project(t, { out: 'build' })
  const made = path.join(config.root, 'build', 'make', current())

  fs.mkdirSync(made, { recursive: true })
  fs.writeFileSync(path.join(made, 'fixture'), 'binary')

  const released = await ops(new Repo(config).release())

  t.absent(tags(released).includes('error'), tags(released).join(' '))
  t.is(
    first(released, 'released').target,
    path.join(config.root, 'build', 'release'),
    'the release is under out, and so is what was collected for it'
  )
})

test('repo - inherit gives a command this process stdio instead of the stream', async (t) => {
  const config = await project(t, {
    inherit: true,
    lifecycle: { make: 'node -e "process.stdout.write(\'\')"' }
  })

  const made = await ops(new Repo(config).make(config.root))

  t.ok(tags(made).includes('script'), 'the command is still reported')
  t.absent(tags(made).includes('output'), 'but its output is not on the stream')
})

test('resolve - hosts are checked, and a resolve command is spawned once without them', async (t) => {
  const config = await project(
    t,
    { lifecycle: { resolve: 'node record.js' } },
    {
      'record.js': `require('fs').writeFileSync('args.txt', process.argv.slice(2).join(' ') || 'none')`
    }
  )

  await ops(new Repo(config).resolve({ hosts: ['linux-x64', 'win32-x64'] }))

  t.is(
    fs.readFileSync(path.join(config.root, 'args.txt'), 'utf8'),
    'none',
    'a resolve command runs once, with no hosts on it'
  )

  const refused = await ops(new Repo(config).resolve({ hosts: ['android-arm64'] }))

  t.ok(
    first(refused, 'error').message.includes('is not in'),
    'but a host the project does not support is still refused'
  )
})

// A tool that is installed and in range is answered from PATH. The source it
// names is asked for a version only to put one in a remedy, so a satisfied
// toolchain reaches no network at all.
test('toolchain - a satisfied tool asks its source nothing', { timeout: 180000 }, async (t) => {
  const { bootstrap, key } = await served(t, {
    '/package.json': JSON.stringify({ name: 'node', version: '99.0.0' })
  })

  const config = await project(t, { toolchain: { node: `pear://${key}#semver:>=1` } })
  const repo = new Repo({ ...config, dir: await tmp(t), bootstrap })

  t.teardown(() => repo.close())

  const asked = await ops(repo.resolve())

  t.absent(tags(asked).includes('error'), tags(asked).join(' '))
  t.is(first(asked, 'tool').tool, 'node', 'the machine has the tool, in range')
  t.absent(tags(asked).includes('offers'), 'and the drive holding 99.0.0 is never read')

  const out = await project(t, { toolchain: { node: `pear://${key}#semver:>=99` } })
  const asking = new Repo({ ...out, dir: await tmp(t), bootstrap })

  t.teardown(() => asking.close())

  const failed = await ops(asking.resolve())

  t.ok(first(failed, 'error').message.includes('99.0.0'), 'out of range, the drive is read for it')
})

test('streams - every method ends with one final, and nothing follows an error', async (t) => {
  const host = current()
  const config = await project(t, { lifecycle: { make: 'node -e "0"' } })
  const made = path.join(config.root, 'out', 'make', host)
  const folder = path.join(config.root, 'deployment')
  const apps = path.join(folder, 'by-arch', host, 'app')
  const gone = path.join(config.root, 'nope')
  const to = await tmp(t)

  fs.mkdirSync(made, { recursive: true })
  fs.writeFileSync(path.join(made, 'fixture'), 'binary')
  fs.mkdirSync(apps, { recursive: true })
  fs.writeFileSync(path.join(apps, 'fixture'), 'binary')
  fs.writeFileSync(
    path.join(folder, 'package.json'),
    JSON.stringify({ name: 'fixture', version: '1.0.0', bin: { fixture: 'cli.js' } })
  )

  const missing = { ...config, toolchain: { 'definitely-not-a-real-tool': '^1' } }

  const runs = [
    ['resolve', () => new Repo(config).resolve(), true],
    ['resolve of a tool the machine has not got', () => new Repo(missing).resolve(), false],
    ['release', () => new Repo(config).release(), true],
    [
      'release of a host with nothing built',
      () => new Repo(config).release({ hosts: ['win32-x64'] }),
      false
    ],
    ['make', () => new Repo(config).make(config.root), true],
    ['make of a path that is not there', () => new Repo(config).make(gone), false],
    ['install', () => new Repo(config).install(folder, { to }), true],
    ['install of a path that is not there', () => new Repo(config).install(gone), false]
  ]

  for (const [what, run, worked] of runs) {
    const all = await ops(run())
    const seen = tags(all)

    t.is(seen.filter((tag) => tag === 'final').length, 1, `${what}: one final`)
    t.is(seen[seen.length - 1], 'final', `${what}: and it is the last op`)
    t.is(first(all, 'final').success, worked, `${what}: which says whether it worked`)

    if (worked === false) t.is(seen[seen.length - 2], 'error', `${what}: nothing after the error`)
  }
})

test('index - every op the code pushes is documented, and every op documented is pushed', (t) => {
  const root = path.join(__dirname, '..')
  const read = (name) => fs.readFileSync(path.join(root, name), 'utf8')

  const documented = new Set(
    [...read('README.md').matchAll(/\{ tag: '([a-z-]+)'/g)].map((hit) => hit[1])
  )

  // error and final are the opstream's own, pushed by pear-opstream, not here.
  documented.delete('error')
  documented.delete('final')

  const source = ['index.js', 'lib/place.js'].map(read).join('\n')
  const pushed = new Set(
    [...source.matchAll(/push\(([^,]+),/g)]
      .map((hit) => hit[1])
      .filter((expr) => /^\s*[{[]/.test(expr) === false) // an array push, not an op
      .map((expr) => expr.replace(/[\w.]+\s*===?\s*'[^']*'/g, '')) // the test of a ternary
      .flatMap((expr) => [...expr.matchAll(/'([a-z-]+)'/g)].map((hit) => hit[1]))
  )

  t.ok(pushed.size > 15, `${pushed.size} ops are pushed`)
  t.alike([...pushed].filter((tag) => documented.has(tag) === false).sort(), [], 'all documented')
  t.alike([...documented].filter((tag) => pushed.has(tag) === false).sort(), [], 'all pushed')
})

test('updater - two appends are one check, and a look that throws is an error event', async (t) => {
  const dir = await tmp(t)
  const link = `git+pear://${ID}/gear`
  const remote = remoted(['refs/tags/v2.0.0'])
  const refs = remote.getAllRefs

  let looks = 0

  remote.getAllRefs = () => {
    looks++
    return refs()
  }

  const updater = new Repo.Updater({
    repo: making(t, { remote }).repo,
    dir,
    upgrade: link,
    name: 'Gear.app',
    version: '1.0.0',
    app: path.join(dir, 'Gear.app'),
    delay: 1000
  })

  await updater.ready()
  await updater._updating

  t.is(looks, 1, 'opening is one look')
  t.ok(updater._delay < 1000, 'and the delay it will wait is inside the bound it was given')

  const scheduled = once(updater, 'update-scheduled')

  remote.core.emit('append')
  remote.core.emit('append')

  await scheduled
  await new Promise((resolve) => setTimeout(resolve, 50))
  await updater._updating

  t.is(looks, 2, 'two appends in a row are one look, not two')

  const waiting = once(updater, 'update-scheduled')

  updater._start = Date.now() - 120000 // no longer a recent boot
  updater._delay = 20000

  remote.core.emit('append')

  await waiting
  await new Promise((resolve) => setTimeout(resolve, 50))

  t.is(looks, 2, 'and an append long after booting waits for the delay')

  await updater.close()

  const broken = new Repo.Updater({
    repo: {
      remote: () =>
        Promise.resolve({
          ...remoted([]),
          getAllRefs: () => Promise.reject(new Error('refs gone'))
        })
    },
    dir,
    upgrade: link,
    name: 'Gear.app',
    version: '1.0.0',
    app: path.join(dir, 'Gear.app'),
    delay: 0
  })

  const [err] = await once(broken, 'error')

  t.is(err.message, 'refs gone', 'a look that throws is an error event, not a throw')

  await broken.close()
})
