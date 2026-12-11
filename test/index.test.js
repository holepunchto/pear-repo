const { test } = require('brittle')
const { once } = require('bare-events')
const fs = require('fs')
const path = require('path')
const process = require('process')
const { spawnSync } = require('child_process')
const tmp = require('test-tmp')
const z32 = require('z32')
const createTestnet = require('hyperdht/testnet')
const Corestore = require('corestore')
const Hyperswarm = require('hyperswarm')

const Repo = require('..')

const helper = require('./helper.js')

const ID = 'g3dgn6r8gey3uao3kfcfd7tgcxrx8upq4bee6g9ndkbt7c79qnky'
const DRIVE = 'smw4thqaqed9iq6bae7a9cxd4fesruixgkafe38jny33ahs33igy'
const PEAR = `pear://${DRIVE}#semver:^3.7.0`
const KEY = `pear://${DRIVE}`
const HOSTS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64']
const TREES = path.join(__dirname, 'fixtures', 'trees')
const FIXTURE = path.join(__dirname, 'fixtures', 'update')
const TIMEOUT = 300000

test('tools - parse() reads the source, name and range of a toolchain entry', (t) => {
  // host: carries no name, so a range written in a name's place is the range.
  t.is(Repo.parse('node', 'host:^1.2.3').range, '^1.2.3', 'host:^1.2.3 is the range it looks like')
  t.is(Repo.parse('node', '^1.2.3').range, '^1.2.3', 'which is what the shorthand reads as too')
  t.exception(
    () => Repo.parse('node', 'host:other'),
    /host: takes no name/,
    'and a name is refused'
  )

  t.alike(
    Repo.parse('npm', 'host:#semver:>=10'),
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
    Repo.parse('bare-build', 'npm:#semver:^1.7.0'),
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
    Repo.parse('bb', 'npm:bare-build#semver:^1.7.0').tool,
    'bare-build',
    'npm:<name> overrides the package name'
  )

  t.alike(
    Repo.parse('pear', PEAR),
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
    Repo.parse('tool', `git+pear://0.42.${ID}/tool#main`),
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
    Repo.parse('tool', `git+pear://${ID}/tool#semver=^1.7.0`).range,
    '^1.7.0',
    'semver= parses the same as semver:'
  )

  t.is(
    Repo.parse('tool', `git+pear://${ID}/tool#semver:>=1 || ^2`).range,
    '>=1 || ^2',
    'a link is a URL, so a range in one is decoded rather than left encoded'
  )

  t.is(Repo.parse('npm', '>=10').scheme, 'host', 'a bare range on a host tool means the machine')
  t.is(
    Repo.parse('bare-build', '^1.7.0').scheme,
    'npm',
    'and means the npm registry for anything else'
  )

  t.exception(() => Repo.parse('bare-build', undefined), /must be a version range, a link/)
  t.exception(() => Repo.parse('bare-build', ''), /must be a version range, a link/)

  t.is(
    Repo.parse('thing', 'github:holepunchto/thing').scheme,
    'foreign',
    'a spec only npm understands parses as foreign instead of throwing'
  )

  t.is(Repo.parse('thing', 'latest').scheme, 'foreign', 'a dist-tag is foreign too')
  t.ok(Repo.linked(Repo.parse('tool', `git+pear://${ID}/tool`)), 'a git+pear:// entry is a link')
  t.ok(
    Repo.linked(Repo.parse('tool', `git+file://pear/${ID}/tool`)),
    "including npm's git+file://pear/ spelling"
  )
  t.ok(Repo.linked(Repo.parse('tool', PEAR)))
  t.absent(
    Repo.linked(Repo.parse('bare-build', 'npm:#semver:^1.7.0')),
    'an npm: entry is not a link'
  )
  t.absent(Repo.linked(Repo.parse('npm', 'host:#semver:>=10')), 'and neither is a host: entry')

  t.exception(
    () => Repo.declared('bare-build', 'github:holepunchto/bare-build'),
    /only npm can resolve/,
    'declared() rejects it: a toolchain entry is never resolved by npm'
  )

  t.ok(Repo.isLink(`git+pear://${ID}/repo`))
  t.absent(Repo.isLink(`pear://${ID}`), 'a pear:// drive is not a repository to clone')
  t.absent(Repo.isLink('out/make/darwin-arm64'))
})

test('tools - matches() checks a version against a semver range', (t) => {
  t.ok(Repo.matches('1.6.2', '^1.6.2'))
  t.ok(Repo.matches('1.7.0', '^1.6.2'))
  t.absent(Repo.matches('2.0.0', '^1.6.2'))
  t.ok(Repo.matches('10.9.3', '>=10'))
  t.absent(Repo.matches('9.9.9', '>=10'))
  t.ok(Repo.matches('1.0.0', undefined), 'no range means no constraint')
  t.exception(() => Repo.matches('1.0.0', 'not-a-range'), /Invalid toolchain range/)
})

test('tools - describe(), remedy() and advice() build the install hint', (t) => {
  t.is(Repo.describe(Repo.parse('npm', 'host:#semver:>=10')), 'the machine')
  t.is(
    Repo.describe(Repo.parse('bb', 'npm:bare-build#semver:^1.7.0')),
    'the npm registry (bare-build)'
  )
  t.is(Repo.describe(Repo.parse('pear', PEAR)), KEY)

  t.is(
    Repo.remedy(Repo.parse('npm', 'host:#semver:>=10')),
    null,
    'a host tool has no install command: the machine owns its version'
  )

  t.is(Repo.remedy(Repo.parse('pear', PEAR), '3.8.0'), `pear install ${KEY}`)
  t.is(
    Repo.remedy(Repo.parse('tool', `git+pear://${ID}/tool`), '1.2.3'),
    `install git+pear://${ID}/tool`,
    'a repository names no tool when the caller gave none to name'
  )
  t.is(
    Repo.remedy(Repo.parse('tool', `git+pear://${ID}/tool`), '1.2.3', 'pear make'),
    `pear make install git+pear://${ID}/tool`,
    'and the caller own invocation when it did'
  )

  t.is(
    Repo.remedy(Repo.parse('bare-build', 'npm:#semver:^1.7.0'), '1.7.0'),
    'npm i -g bare-build@1.7.0',
    'the command names the version npm has, not the range'
  )

  const suggest = (spec, offers) => {
    const entry = Repo.parse('pear', spec)
    return Repo.advice(entry, offers, Repo.fits(offers, entry.range))
  }

  t.is(suggest(PEAR, null), '', 'no version read means no advice')

  t.is(suggest(`${KEY}#semver:^3.7.1`, '3.7.0'), '', 'a version outside the range gives no advice')

  t.is(
    suggest(`${KEY}#semver:^3.7.0`, '3.7.5'),
    `\nInstall 3.7.5 with: pear install ${KEY}`,
    'a version inside the range gives the install command'
  )

  t.is(Repo.fits('3.7.5', 'not-a-range'), null, 'an unparseable range fits nothing')
  t.is(suggest(`${KEY}#semver:not-a-range`, '3.7.5'), '', 'so there is no advice either')
})

test('hosts - assertHost() rejects a host it does not know', (t) => {
  t.is(Repo.assertHost('linux-x64'), 'linux-x64')
  t.exception(() => Repo.assertHost('plan9-amd64'), /Unsupported host/)
  t.is(
    Repo.assertHost('android-x64'),
    'android-x64',
    'a host bare-build builds for is a host, whatever pear-build can collect'
  )
  t.ok(/^[a-z0-9]+-[a-z0-9]+$/.test(Repo.current()), `this host is ${Repo.current()}`)
})

test('toolchain - resolve() checks installed versions and installs nothing', async (t) => {
  const asserted = await helper.audit(t, { toolchain: { git: '>=2' } })

  t.alike(
    helper.tags(asserted),
    ['tool', 'surveyed', 'met', 'final'],
    'the toolchain pass, then the tree survey'
  )
  t.is(helper.first(asserted, 'tool').tool, 'git')
  t.is(helper.first(asserted, 'tool').from, 'host')
  t.ok(helper.first(asserted, 'final').success)

  const nothing = await helper.audit(t, {})
  t.alike(
    helper.tags(nothing),
    ['surveyed', 'met', 'final'],
    'no toolchain declared means no tool ops'
  )

  const linked = await helper.audit(t, { toolchain: { git: 'host:#semver:>=2' } })
  t.is(helper.first(linked, 'tool').tool, 'git')

  const bad = await helper.audit(t, { toolchain: { npm: '>=9999' }, label: 'pear.json#make' })

  t.is(helper.tags(bad)[0], 'error', 'a version outside the range is an error op, not a throw')
  t.ok(
    helper.first(bad, 'error').message.includes('does not satisfy pear.json#make.toolchain.npm'),
    'and the message points at the config key, using the label'
  )
  t.absent(helper.first(bad, 'final').success)

  const missing = await helper.audit(t, { toolchain: { 'definitely-not-a-real-tool': '^1' } })

  t.ok(
    helper.first(missing, 'error').message.includes('is not installed'),
    'a tool that is not installed is named in the error'
  )
})

test('toolchain - a pear:// alias has no key, so the drive cannot be read', async (t) => {
  const config = await helper.project(t, {
    toolchain: { tool: 'pear://keet#semver:^1.0.0' },
    lifecycle: { resolveUnmet: false }
  })
  const repo = new Repo(config)
  const read = await helper.ops(repo.resolve())
  await repo.close()

  // An alias has no key behind it, so the drive cannot be read. That is
  // reported, and the installed version is what the check falls back on.
  t.ok(
    helper.tags(read).includes('error') || helper.tags(read).includes('unresolved'),
    'an alias is reported rather than connected to'
  )
})

test('resolve - checks the toolchain, then surveys the dependency tree', async (t) => {
  const config = await helper.project(
    t,
    { toolchain: { git: '>=2' }, lifecycle: { resolveUnmet: false } },
    {},
    { dependencies: { b4a: '^1.9.0' } }
  )

  const both = await helper.ops(new Repo(config).resolve())

  t.alike(
    helper.tags(both),
    ['tool', 'surveyed', 'met', 'final'],
    'the toolchain is checked before the tree'
  )
  t.alike(
    helper.first(both, 'surveyed'),
    { pear: 0, unmet: 1, total: 1 },
    'a registry dependency counts as unmet'
  )

  const declared = await helper.ops(
    new Repo({
      ...config,
      lifecycle: { resolveUnmet: false, toolchain: 'node tools.js' }
    }).resolve()
  )

  t.alike(
    helper.tags(declared),
    ['tool', 'surveyed', 'met', 'final'],
    'lifecycle.toolchain is not a step, so declaring it changes nothing'
  )

  const nothing = await helper.ops(new Repo({ ...config, toolchain: {} }).resolve())

  t.absent(helper.tags(nothing).includes('tool'), 'an empty toolchain checks nothing')

  const resolved = await helper.ops(
    new Repo({ ...config, lifecycle: { resolveUnmet: 'node -e "process.exit(0)"' } }).resolve()
  )

  t.alike(helper.tags(resolved), ['tool', 'surveyed', 'script', 'met', 'final'])
  t.is(
    helper.first(resolved, 'script').command,
    'node -e "process.exit(0)"',
    'the command that ran is on the script op'
  )

  const own = await helper.project(
    t,
    { toolchain: { git: '>=2' }, lifecycle: { resolve: 'node record.js' } },
    { 'record.js': `require('fs').writeFileSync('resolved.txt', 'ran')` }
  )

  const theirs = await helper.ops(new Repo(own).resolve())

  t.alike(
    helper.tags(theirs),
    ['tool', 'script', 'met', 'final'],
    'lifecycle.resolve replaces the tree survey rather than running beside it'
  )
  t.is(helper.first(theirs, 'script').command, 'node record.js')
  t.is(
    fs.readFileSync(path.join(own.root, 'resolved.txt'), 'utf8'),
    'ran',
    'and the command actually ran'
  )

  const skipped = await helper.ops(new Repo({ ...config, lifecycle: { resolve: false } }).resolve())

  t.alike(helper.tags(skipped), ['final'], 'resolve: false skips the toolchain check too')

  const bare = await helper.project(t, { lifecycle: {} })
  const defaulted = await helper.ops(new Repo(bare).resolve())

  t.absent(
    helper.tags(defaulted).includes('script'),
    'with no command configured nothing is spawned: there is no default'
  )

  const asked = await helper.ops(new Repo(bare).resolve({ met: 'npm install' }))

  t.is(
    helper.first(asked, 'script').command,
    'npm install',
    'and opts.met supplies the command for a single run'
  )
})

test('resolve - runs resolveMet or resolveUnmet depending on the survey', async (t) => {
  const lifecycle = { resolveMet: 'node -e "0"', resolveUnmet: 'node -e "1"' }

  const registry = await helper.project(t, { lifecycle }, {}, { dependencies: { b4a: '^1.9.0' } })
  const unmet = await helper.ops(new Repo(registry).resolve())

  t.is(helper.first(unmet, 'surveyed').unmet, 1, 'a registry dependency leaves the tree unmet')
  t.is(
    helper.first(unmet, 'script').command,
    'node -e "1"',
    'so resolveUnmet is the command that runs'
  )

  const bare = await helper.project(t, { lifecycle })
  const met = await helper.ops(new Repo(bare).resolve())

  t.is(helper.first(met, 'surveyed').unmet, 0, 'every dependency is a pear link')
  t.is(helper.first(met, 'script').command, 'node -e "0"', 'so resolveMet is the command that runs')

  const neither = await helper.ops(
    new Repo({ ...bare, lifecycle: { resolveMet: false } }).resolve()
  )

  t.absent(helper.tags(neither).includes('script'), 'and false on the branch taken spawns nothing')

  const crossed = await helper.ops(
    new Repo({ ...registry, lifecycle: { resolveMet: 'node -e "0"' } }).resolve()
  )

  t.absent(helper.tags(crossed).includes('script'), 'the command for the other branch is not used')
})

test('resolve - a pear dependency needs git settings in .npmrc', async (t) => {
  const config = await helper.project(
    t,
    { lifecycle: { resolveUnmet: false } },
    {},
    { dependencies: { alpha: `git+file://pear/${ID}/alpha` } }
  )

  const blocked = await helper.ops(new Repo(config).resolve())

  t.is(
    helper.first(blocked, 'surveyed').pear,
    1,
    "npm's git+file://pear/ spelling counts as a pear dependency"
  )
  t.ok(helper.tags(blocked).includes('blocked'))
  t.ok(helper.first(blocked, 'error').message.includes('.npmrc'), 'and the error names .npmrc')

  fs.writeFileSync(path.join(config.root, '.npmrc'), 'git=git+pear\nallow-git=all\n')

  const fine = await helper.ops(new Repo(config).resolve())
  t.absent(helper.tags(fine).includes('blocked'), 'with both keys set nothing is blocked')

  fs.writeFileSync(path.join(config.root, '.npmrc'), '; git=nope\ngit=git\nallow-git=all\n')

  const wrong = await helper.ops(new Repo(config).resolve())
  t.is(
    helper.first(wrong, 'blocked').key,
    'git',
    'comment lines are skipped, and the wrong value is named'
  )
  t.ok(helper.first(wrong, 'blocked').message.includes('not "git=git"'))
})

// The make step is only reached through a clone, so release is used here to
// exercise the step dispatcher that every step shares.
test('lifecycle - a step is a command string, a function, or false', async (t) => {
  const config = await helper.project(
    t,
    { lifecycle: { release: 'npm run release' } },
    {
      'record.js': `require('fs').writeFileSync('ran.txt', [process.argv.slice(2).join(' ') || 'none', process.env.PEAR_MAKE_CONFIRM].join('|'))`
    },
    { scripts: { release: 'node record.js' } }
  )

  const read = () => fs.readFileSync(path.join(config.root, 'ran.txt'), 'utf8')

  await helper.ops(new Repo(config).release())
  t.is(read(), `${Repo.current()}|0`, 'the command is handed the host it is building for')

  await helper.ops(new Repo(config).release({ hosts: ['linux-x64', 'win32-x64'] }))
  t.is(
    read(),
    'linux-x64 win32-x64|0',
    'every requested host is passed at once, and consent goes in the environment, ' +
      'because a flag here would belong to the project own command'
  )

  const own = []
  const fn = await helper.ops(
    new Repo({ ...config, lifecycle: { release: (opts) => own.push(opts.dir) } }).release()
  )

  t.alike(own, [config.root], 'a function step is called with the directory')
  t.absent(helper.tags(fn).includes('error'))

  const skipped = await helper.ops(new Repo({ ...config, lifecycle: { release: false } }).release())
  t.absent(helper.tags(skipped).includes('releasing'), 'false skips the step')
  t.absent(helper.tags(skipped).includes('error'), 'and skipping is not an error')
})

test('lifecycle - a step that spawned this process is the builtin, not another spawn', async (t) => {
  const config = await helper.project(
    t,
    { lifecycle: { release: 'npm run release' } },
    {
      'record.js': `require('fs').writeFileSync('ran.txt', [process.env.PEAR_REPO_STEP, process.env.PEAR_REPO_STEP_ROOT].join('|'))`
    },
    { scripts: { release: 'node record.js' } }
  )

  const made = path.join(config.root, 'out', 'make', Repo.current())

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

  const other = await helper.ops(new Repo(config).release())

  t.ok(
    helper.tags(other).includes('script'),
    'a step of another project is not this one, so it is spawned'
  )
  t.is(
    fs.readFileSync(ran, 'utf8'),
    `release|${root}`,
    'and the spawn says which step it is, and for which project'
  )

  fs.rmSync(ran)
  process.env.PEAR_REPO_STEP_ROOT = root

  const here = await helper.ops(new Repo(config).release())

  t.absent(helper.tags(here).includes('script'), 'the step is this process, so nothing is spawned')
  t.absent(fs.existsSync(ran), 'the project own command did not run again')
  t.ok(helper.tags(here).includes('released'), 'pear-repo collected the release itself instead')

  process.env.PEAR_REPO_STEP = 'make'

  const named = await helper.ops(new Repo(config).release())

  t.ok(helper.tags(named).includes('script'), 'a step env for another step leaves this one alone')
})

test('release - errors when there is nothing built, or nowhere to put it', async (t) => {
  const config = await helper.project(t)
  const made = path.join(config.root, 'out', 'make', 'linux-x64')

  fs.mkdirSync(made, { recursive: true })
  fs.writeFileSync(path.join(made, 'one'), 'x')
  fs.writeFileSync(path.join(made, '.DS_Store'), 'x')

  const missing = await helper.ops(new Repo(config).release({ hosts: ['win32-x64'] }))
  t.ok(
    helper.first(missing, 'error').message.includes('win32-x64 is not built'),
    'a host with nothing built says so, and names no tool it was not given'
  )

  const told = await helper.ops(
    new Repo({ ...config, invocation: 'npm run make --' }).release({ hosts: ['win32-x64'] })
  )

  t.ok(
    helper.first(told, 'error').message.includes('run: npm run make -- --host win32-x64'),
    'and names the caller own command when it has one'
  )

  const none = await helper.ops(new Repo(await helper.project(t)).release())

  t.ok(
    helper.first(none, 'error').message.includes('holds no built host'),
    'a release nobody gave hosts to collects what is built, and a project with nothing built says so'
  )

  const second = path.join(config.root, 'out', 'make', 'darwin-x64')

  fs.mkdirSync(second, { recursive: true })
  fs.writeFileSync(path.join(second, 'two'), 'x')

  const every = await helper.ops(new Repo(config).release())

  t.alike(
    helper.first(every, 'releasing').apps.map((app) => app.host),
    ['darwin-x64', 'linux-x64'],
    'and a release nobody gave hosts to collects every host that is built, not just this one'
  )

  const empty = path.join(config.root, 'out', 'make', 'linux-arm64')
  fs.mkdirSync(empty, { recursive: true })

  const nothing = await helper.ops(new Repo(config).release({ paths: [empty] }))
  t.ok(helper.first(nothing, 'error').message.includes('is empty'))

  const elsewhere = await helper.ops(
    new Repo({ ...config, lifecycle: { release: 'npm run release' } }).release({ to: '/tmp/x' })
  )

  t.ok(
    helper.first(elsewhere, 'error').message.includes('to cannot be honoured'),
    'a project that collects its own release decides the target, so to is refused'
  )
})

test('make - a path that does not exist errors', async (t) => {
  const config = await helper.project(t)
  const gone = await helper.ops(new Repo(config).make(path.join(config.root, 'nope')))

  t.ok(helper.first(gone, 'error').message.includes('No such path'))
})

test('make - runs the make step from the config, asking for consent first', async (t) => {
  const config = await helper.project(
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

  const plain = await helper.ops(new Repo({ ...config, confirm: true, ask: yes }).make(config.root))

  t.ok(helper.tags(plain).includes('script'), 'the make step ran')
  t.absent(helper.tags(plain).includes('installing'), 'and nothing was installed')
  t.absent(helper.tags(plain).includes('error'))
  t.alike(asked, [{ what: 'make', command: 'npm run make' }], 'consent was asked for, and granted')
  t.is(read(), 'none', 'no hosts means no arguments are added')
  t.is(consent(), '1', 'and PEAR_MAKE_CONFIRM is 1, so the child may prompt')

  const no = await helper.ops(
    new Repo({ ...config, confirm: true, ask: () => false }).make(config.root)
  )

  t.ok(
    helper.first(no, 'error').message.includes('Declined'),
    'a declined prompt comes back as an error op'
  )
  t.absent(helper.tags(no).includes('script'), 'and nothing is spawned')

  await helper.ops(new Repo(config).make(config.root, { hosts: ['linux-x64'] }))
  t.is(read(), '--host linux-x64', '--host is the only argument added')
  t.is(consent(), '0', 'and PEAR_MAKE_CONFIRM is 0 when confirm is off')
})

test('make - with no ask of its own, the question is an op whoever reads answers', async (t) => {
  const config = await helper.project(
    t,
    {
      confirm: true,
      lifecycle: {
        make: ({ dir, push, shell }) => {
          push('compiling', { dir, host: Repo.current() })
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
  const order = helper.tags(yes)
  const asked = helper.first(yes, 'approve')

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
  t.ok(helper.first(yes, 'script').asked, 'the command was already shown, so the script op says so')
  t.is(fs.readFileSync(made, 'utf8'), 'ran', 'and a yes spawned it')

  fs.rmSync(made)

  const no = await answered(false)

  t.ok(helper.first(no, 'error').message.includes('Declined'), 'a no comes back as an error op')
  t.absent(helper.tags(no).includes('script'), 'and nothing is spawned')
  t.absent(fs.existsSync(made), 'the command never ran')
})

test('make - a consumer that walks away from the question declines it', async (t) => {
  let settle = null
  const ended = new Promise((resolve) => (settle = resolve))

  const config = await helper.project(t, {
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

  const fresh = await helper.project(t, { lifecycle }, files, {
    dependencies: { 'a-dependency': '^1.0.0' }
  })

  const ran = (config) => {
    const file = path.join(config.root, 'ran.txt')
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  }

  const built = await helper.ops(new Repo(fresh).make(fresh.root))

  t.absent(helper.tags(built).includes('error'), helper.tags(built).join(' '))
  t.ok(helper.tags(built).includes('surveyed'), 'a declared tree with no node_modules is surveyed')
  t.alike(steps(built), ['dependencies', 'make'], 'and installed before the build step runs')
  t.is(ran(fresh), 'install\nmake\n', 'which is the order they ran in')

  fs.mkdirSync(path.join(fresh.root, 'node_modules'))
  fs.rmSync(path.join(fresh.root, 'ran.txt'))

  const again = await helper.ops(new Repo(fresh).make(fresh.root))

  t.absent(helper.tags(again).includes('surveyed'), 'a tree that is installed is left alone')
  t.alike(steps(again), ['make'], 'and the build is the only step')
  t.is(ran(fresh), 'make\n', 'nothing was installed')

  const nothing = await helper.project(t, { lifecycle }, files)
  const bare = await helper.ops(new Repo(nothing).make(nothing.root))

  t.absent(
    helper.tags(bare).includes('surveyed'),
    'a project that declares no dependencies has no tree'
  )
  t.alike(steps(bare), ['make'], 'so there is nothing to resolve before building it')
})

test('make - a project that declares no make step has nothing to make', async (t) => {
  const config = await helper.project(t, { lifecycle: { resolve: false } })
  const all = await helper.ops(new Repo(config).make(config.root))

  t.ok(
    helper.first(all, 'error').message.includes('Nothing to make'),
    'and pear-repo has no build of its own to fall back on'
  )
})

test('make - a function step is handed dir, target and shell()', async (t) => {
  const asked = []

  const config = await helper.project(t, {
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

  const made = await helper.ops(new Repo(config).make(config.root, { target: ['production'] }))

  t.alike(
    asked,
    [{ dir: config.root, target: ['production'] }],
    'the step is handed the directory and the target'
  )
  t.ok(
    helper.tags(made).includes('preparing'),
    'a command run through shell() is reported on the stream'
  )
  t.is(
    fs.readFileSync(path.join(config.root, 'prepared.txt'), 'utf8'),
    'linux-x64',
    'and it ran with the environment the step asked for'
  )
  t.absent(helper.tags(made).includes('error'))
})

test('make - a link needs a destination, and a release folder is not rebuilt', async (t) => {
  const config = await helper.project(t)

  const kept = await helper.ops(new Repo(config).make(`git+pear://${ID}/thing`))
  t.ok(
    helper.first(kept, 'error').message.includes('nothing would be kept'),
    'a link is only cloned in order to install it, so it needs a destination'
  )

  const folder = path.join(config.root, 'deployment')
  fs.mkdirSync(path.join(folder, 'by-arch'), { recursive: true })

  const already = await helper.ops(new Repo(config).make(folder))
  t.ok(
    helper.first(already, 'error').message.includes('already a deployment folder'),
    'and a release folder can only be placed, never made'
  )

  const empty = path.join(config.root, 'nothing')
  fs.mkdirSync(empty, { recursive: true })

  const bare = await helper.ops(new Repo(config).make(empty))
  t.ok(helper.first(bare, 'error').message.includes('nothing to build here'))
})

test('lifecycle - resolveMet and resolveUnmet have to be command strings', async (t) => {
  const config = await helper.project(t)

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
  const config = await helper.project(t, { lifecycle: { make: 'node -e "0"', release: false } })

  const built = await helper.ops(new Repo(config).install(config.root))

  t.is(helper.first(built, 'script').command, 'node -e "0"', 'a project path runs the make step')

  const folder = path.join(config.root, 'out', 'release')
  fs.mkdirSync(path.join(folder, 'by-arch'), { recursive: true })

  const placed = await helper.ops(new Repo(config).install(folder))

  t.absent(helper.tags(placed).includes('script'), 'a release folder is placed without being built')
  t.ok(helper.tags(placed).includes('installing'), 'it goes straight to installing')
})

test('tree - survey() splits dependencies into pear links and the rest', (t) => {
  t.alike(
    Repo.survey(helper.tree(TREES, 'mixed')).unmet.map((dep) => dep.name),
    ['b4a'],
    'a registry dependency is unmet'
  )
  t.is(Repo.survey(helper.tree(TREES, 'mixed')).pear.length, 1)
  t.is(Repo.survey(helper.tree(TREES, 'mixed')).total, 2)
  t.is(Repo.survey(helper.tree(TREES, 'pure')).unmet.length, 0)
  t.is(Repo.survey({}).total, 0, 'a manifest with no dependencies surveys empty')

  t.ok(Repo.isPear(`git+file://pear/${ID}/repo`), "npm's git+file://pear/ spelling")
  t.ok(Repo.isPear(`git+pear://${ID}/repo`))
  t.ok(Repo.isPear(`pear://${ID}`))
  t.absent(Repo.isPear('^1.9.0'))
  t.absent(Repo.isPear('github:holepunchto/thing'))
  t.absent(Repo.isPear('file:../thing'))
})

test('tree - survey() reads each dependency with the link grammar', (t) => {
  const found = Repo.survey(helper.tree(TREES, 'mixed'))

  t.is(found.pear[0].entry.scheme, 'repo', 'a git+file://pear/ spec reads as a repo link')
  t.is(
    found.pear[0].entry.address,
    'git+pear://btqgst8y8h1muuj9aqgtubgzgpsucefduouahtby56kizojnuaro/alpha',
    'and is normalized to git+pear://'
  )
  t.is(found.unmet[0].entry.scheme, 'npm', 'a semver range is an npm dependency')

  t.is(
    Repo.survey({ dependencies: { thing: 'github:holepunchto/thing' } }).unmet[0].entry.scheme,
    'foreign',
    'a spec pear-repo cannot read is foreign, not an error'
  )

  t.is(
    Repo.survey({ dependencies: { thing: '' } }).unmet.length,
    1,
    'and an empty spec is unmet too'
  )

  t.is(
    Repo.survey({ dependencies: { pear: '^3.7.0' } }).unmet[0].entry.scheme,
    'npm',
    'the host shorthand is a toolchain rule: a dependency named pear is an npm package'
  )
})

test('tree - plan() hoists a shared dependency when the versions agree', async (t) => {
  const planned = await Repo.plan(helper.tree(TREES, 'pure'), {
    read: helper.reader(TREES, 'pure')
  })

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
  const planned = await Repo.plan(helper.tree(TREES, 'conflict'), {
    read: helper.reader(TREES, 'conflict')
  })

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
  const shallow = await Repo.plan(helper.tree(TREES, 'mixed'), {
    read: helper.reader(TREES, 'mixed')
  })

  t.absent(shallow.pure)
  t.is(shallow.layout, null, 'no layout is returned, so nothing is half planned')
  t.alike(
    shallow.unmet.map((dep) => dep.name),
    ['b4a'],
    'the top level answers it, with no manifests read'
  )

  const buried = await Repo.plan(helper.tree(TREES, 'deep'), { read: helper.reader(TREES, 'deep') })

  t.absent(buried.pure, 'an unmet dependency two levels down counts the same')
  t.alike(
    buried.unmet.map((dep) => `${dep.under}/${dep.name}`),
    ['gamma/streamx']
  )
  t.is(buried.layout, null)
})

test('tree - plan() terminates on a dependency cycle', async (t) => {
  const planned = await Repo.plan(helper.tree(TREES, 'cyclic'), {
    read: helper.reader(TREES, 'cyclic')
  })

  t.ok(planned.pure)
  t.alike(planned.layout.map((dep) => dep.name).sort(), ['alpha', 'beta'])
})

test('tree - a dependency that cannot be read is listed unmet, not thrown', async (t) => {
  const planned = await Repo.plan(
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
  t.absent(
    requires('index.js').includes('pear-install'),
    'a pear:// link is placed by spawning pear install, not by installing it here'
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
    ['constructor', 'install', 'make', 'release', 'remote', 'resolve', 'step'],
    'the public methods: resolve, make, release, install, remote and step'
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
  const config = await helper.project(t)
  const link = `git+pear://${ID}/foo`
  const repo = new Repo({ ...config, dir: await tmp(t) })

  t.absent('updater' in repo, 'a repo has no updater property')
  t.absent(repo.opts.upgrade, 'and upgrade is not a repo option')

  const remote = helper.remoting(repo)

  const updater = new Repo.Updater({ repo, dir: repo.dir, upgrade: link, name: 'Foo' })

  t.is(updater.repo, repo, 'the updater keeps the repo it was passed')
  t.is(updater.repository, 'foo', 'and the repository name from the link')

  await repo.ready()
  t.absent(updater.opened, 'readying the repo does not ready the updater')

  await updater.ready()
  t.ok(updater.opened, 'the caller readies the updater')
  t.is(updater.remote, remote, 'and it watches the remote the repo opened for that link')

  await updater.close()
  await repo.close()

  t.ok(updater.closed)
})

test('errors - the text helpers write their own message', (t) => {
  const npm = Repo.parse('npm', 'npm:#semver:^1.0.0')
  const host = Repo.parse('git', 'host:#semver:>=2')
  const repo = Repo.parse('tool', `git+pear://${ID}/tool`)

  t.is(Repo.describe(host), 'the machine')
  t.ok(Repo.describe(npm).includes('the npm registry'))
  t.is(Repo.describe(repo), repo.address)

  t.is(Repo.remedy(host, '1.0.0'), null, 'a host tool has no install command')
  t.is(Repo.advice(host, '1.0.0', true), '', 'so there is no advice for it')
  t.is(Repo.advice(npm, null, true), '', 'no version read means no advice')
  t.is(Repo.advice(npm, '1.2.3', false), '', 'and a version outside the range gives none')
  t.ok(Repo.advice(npm, '1.2.3', true).includes('npm i -g npm@1.2.3'))

  t.ok(Repo.Error.gipMissing('git-remote-git+pear', 'why').includes('pear install pear://'))
  t.ok(Repo.Error.npmrc('.npmrc', 'git', 'git+pear', undefined).includes('needs "git=git+pear"'))
  t.ok(Repo.Error.npmrc('.npmrc', 'git', 'git+pear', 'git').includes('not "git=git"'))
  t.ok(Repo.Error.npmrcMissing('.npmrc', 'git', 'git+pear').includes('does not exist'))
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

  t.is(sites.length, 34, 'every throw in the package is accounted for')
  t.ok(thrown.size > 0, `${thrown.size} codes are thrown`)
  t.alike(
    [...thrown].filter((code) => Repo.Error.known().includes(code) === false),
    [],
    'and every one of them is known to pear-errors or to this package'
  )
  t.alike(bare, [], 'every throw hands over what it knows as info')

  t.ok(Repo.Error.known().includes('ERR_DECLINED'), 'the codes this package adds are its own')
  t.ok(Repo.Error.known().includes('ERR_NOT_FOUND'), 'and the core ones come with them')

  const declined = Repo.Error.ERR_DECLINED('Declined: npm i')

  t.ok(declined instanceof Error, 'an error is an Error')
  t.is(declined.code, 'ERR_DECLINED', 'and says which code it is')
  t.is(declined.name, declined.code)
  t.is(declined.message, 'Declined: npm i')
  t.is(Repo.Error.ERR_UNSATISFIED('x').code, 'ERR_UNSATISFIED')
  t.is(Repo.Error.ERR_STEP_MISSING('x').code, 'ERR_STEP_MISSING')
  t.is(Repo.Error.ERR_STEP_REENTERED('x').code, 'ERR_STEP_REENTERED')
  t.is(Repo.Error.ERR_NOT_FOUND('x').code, 'ERR_NOT_FOUND', 'a core code is thrown the same way')

  t.exception(
    () => Repo.assertHost('nope'),
    /Known hosts/,
    'an unsupported host names the known ones'
  )
  t.exception(
    () => Repo.parse('t', 'host:name'),
    /cannot read as a link/,
    'host: takes only a range'
  )
})

test('install - places a release into the directory given', async (t) => {
  const home = await tmp(t)
  const to = await tmp(t)
  const config = await helper.project(t, { home }, {}, { bin: { foo: 'cli.js' } })
  const folder = path.join(config.root, 'release')
  const apps = path.join(folder, 'by-arch', Repo.current(), 'app')
  let app = null

  const build = () => {
    fs.mkdirSync(apps, { recursive: true })
    fs.writeFileSync(path.join(apps, helper.binary('foo')), '#!/bin/sh\necho foo\n')
    app = helper.container(apps, 'foo')
  }

  build()
  fs.writeFileSync(
    path.join(folder, 'package.json'),
    JSON.stringify({ name: 'foo', version: '1.0.0', bin: { foo: 'cli.js' } })
  )

  const placed = await helper.ops(new Repo(config).install(folder, { to }))

  t.absent(helper.tags(placed).includes('error'), helper.tags(placed).join(' '))
  t.ok(
    fs.existsSync(path.join(to, helper.binary('foo'))),
    'the bin lands in the directory asked for'
  )
  t.ok(fs.existsSync(path.join(to, app)), 'with the app container beside it')
  t.is(
    (
      fs.statSync(path.join(to, helper.binary('foo'))).mode & (helper.windows() ? 0o444 : 0o777)
    ).toString(8),
    helper.windows() ? '444' : '755',
    'and the bin is readable and executable as this OS marks one'
  )
  t.is(helper.tags(placed).filter((tag) => tag === 'app').length, 2, 'an app op per file placed')
  t.is(helper.first(placed, 'placed').installed, 2, 'and the tally counts both')

  build() // the files were moved out, so rebuild them for the second run

  const again = await helper.ops(new Repo(config).install(folder, { to }))

  t.ok(
    /Refusing to overwrite|Already installed/.test(helper.first(again, 'error').message),
    'a second install over the same destination is refused'
  )
})

test('install - a release with nothing built for this host, and an unreadable manifest', async (t) => {
  const home = await tmp(t)
  const to = await tmp(t)
  const config = await helper.project(t, { home })
  const folder = path.join(config.root, 'release')
  const apps = path.join(folder, 'by-arch', Repo.current(), 'app')
  const manifest = path.join(folder, 'package.json')

  fs.mkdirSync(apps, { recursive: true })
  fs.writeFileSync(path.join(apps, '.DS_Store'), 'x')
  fs.writeFileSync(manifest, JSON.stringify({ name: 'foo', bin: 'cli.js' }))

  const bare = await helper.ops(new Repo(config).install(folder, { to }))

  t.ok(
    /Not found for/.test(helper.first(bare, 'error').message),
    'a by-arch with nothing to place names the host it found nothing for'
  )

  fs.writeFileSync(manifest, '{ not json')

  const unreadable = await helper.ops(new Repo(config).install(folder, { to }))

  t.ok(
    /Could not read/.test(helper.first(unreadable, 'error').message),
    'and a manifest that will not parse is reported rather than thrown'
  )
})

test('install - a release built for other hosts says which it has', async (t) => {
  const home = await tmp(t)
  const to = await tmp(t)
  const config = await helper.project(t, { home })
  const folder = path.join(config.root, 'release')
  const elsewhere = Repo.current() === 'linux-arm64' ? 'linux-x64' : 'linux-arm64'

  fs.mkdirSync(path.join(folder, 'by-arch', elsewhere, 'app'), { recursive: true })
  fs.writeFileSync(
    path.join(folder, 'package.json'),
    JSON.stringify({ name: 'foo', version: '1.0.0', bin: { foo: 'cli.js' } })
  )

  const missing = await helper.ops(new Repo(config).install(folder, { to }))
  const why = helper.first(missing, 'error').message

  t.ok(why.includes(`nothing built for ${Repo.current()}`), 'the host it found nothing for')
  t.ok(why.includes(`It has: ${elsewhere}`), 'and the hosts the folder does have')

  fs.rmSync(path.join(folder, 'by-arch'), { recursive: true })
  fs.mkdirSync(folder, { recursive: true })

  const none = await helper.ops(new Repo(config).install(folder, { to }))

  t.absent(
    helper.first(none, 'error').message.includes('It has:'),
    'and no by-arch at all names no hosts'
  )
})

test('install - PEAR_REPO_NO_PATH=1 leaves PATH alone', async (t) => {
  const home = await tmp(t)
  const config = await helper.project(t, { home }, {}, { bin: { foo: 'cli.js' } })
  const folder = path.join(config.root, 'release')
  const apps = path.join(folder, 'by-arch', Repo.current(), 'app')
  const was = process.env.SHELL

  fs.mkdirSync(apps, { recursive: true })
  fs.writeFileSync(path.join(apps, helper.binary('foo')), '#!/bin/sh\necho foo\n')
  fs.writeFileSync(
    path.join(folder, 'package.json'),
    JSON.stringify({ name: 'foo', version: '1.0.0', bin: { foo: 'cli.js' } })
  )

  process.env.SHELL = '/bin/zsh'
  process.env.PEAR_REPO_NO_PATH = '1'

  t.teardown(() => {
    process.env.SHELL = was ?? ''
    process.env.PEAR_REPO_NO_PATH = '0'
  })

  const placed = await helper.ops(new Repo(config).install(folder))

  t.absent(helper.tags(placed).includes('error'), helper.tags(placed).join(' '))
  t.absent(helper.tags(placed).includes('path'), 'no directory is reported as added to PATH')
  t.absent(fs.existsSync(path.join(home, '.zshrc')), 'and no profile is written')
})

test('updater - a tag newer than this build is built and swapped in', async (t) => {
  const dir = await tmp(t)
  const app = path.join(await tmp(t), helper.bundle('Foo'))
  const link = `git+pear://${ID}/foo`
  const remote = helper.remoted(ID, [
    'refs/tags/v1.0.0',
    'refs/tags/v2.0.0',
    'refs/tags/junk',
    'refs/heads/main'
  ])

  fs.writeFileSync(app, 'this build')

  const { repo, calls } = helper.making(t, {
    id: ID,
    remote,
    ops: [
      { tag: 'output', data: { chunk: 'building' } },
      { tag: 'compiling', data: { host: Repo.current() } }
    ],
    writes: {
      [helper.bundle('Foo')]: 'the next build',
      'package.json': JSON.stringify({ version: '2.0.0' })
    }
  })

  const updater = new Repo.Updater({
    repo,
    dir,
    upgrade: link,
    name: helper.bundle('Foo'),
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
    `git+pear://0.7.${ID}/foo`,
    'and the link is pinned to the fork and length it was read at'
  )
  t.is(updater.tag, 'v2.0.0')
  t.ok(updater.updated)

  if (helper.windows() === false) {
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
  }

  await updater.close()
})

test('updater - when no update is offered', async (t) => {
  const dir = await tmp(t)
  const link = `git+pear://${ID}/foo`

  const off = new Repo.Updater({
    ...(helper.making(t, { id: ID }).repo && { repo: helper.making(t, { id: ID }).repo }),
    dir,
    upgrade: link,
    name: helper.bundle('Foo'),
    updates: false,
    app: path.join(dir, helper.bundle('Foo'))
  })

  await off.ready()
  await off.applyUpdate()

  t.is(off.release, null, 'updates: false watches nothing and builds nothing')
  await off.close()

  const source = new Repo.Updater({
    repo: helper.making(t, { id: ID }).repo,
    dir,
    upgrade: link,
    name: helper.bundle('Foo'),
    version: '1.0.0'
  })

  await source.ready()

  t.is(source.bundled, false, 'no app means a source checkout')
  await source.applyUpdate()
  t.is(source.release, null, 'so nothing is watched')
  await source.close()

  const older = new Repo.Updater({
    repo: helper.making(t, { id: ID, remote: helper.remoted(ID, ['refs/tags/v1.0.0']) }).repo,
    dir,
    upgrade: link,
    name: helper.bundle('Foo'),
    version: '2.0.0',
    app: path.join(dir, helper.bundle('Foo'))
  })

  await older.ready()
  await older._updating

  t.is(older.release, null, 'a tag at or below this build is no update')
  await older.close()

  const skipped = new Repo.Updater({
    repo: helper.making(t, { id: ID, remote: helper.remoted(ID, ['refs/tags/v9.0.0']) }).repo,
    dir,
    upgrade: link,
    name: helper.bundle('Foo'),
    version: '1.0.0',
    app: path.join(dir, helper.bundle('Foo')),
    skipUpdate: () => true
  })

  await skipped.ready()
  await skipped._updating

  t.is(skipped.release, null, 'and skipUpdate() holds a release back')
  await skipped.close()

  const none = new Repo.Updater({
    repo: helper.making(t, { id: ID, remote: helper.remoted(ID, ['refs/heads/main']) }).repo,
    dir,
    upgrade: link,
    name: helper.bundle('Foo'),
    version: '1.0.0',
    app: path.join(dir, helper.bundle('Foo'))
  })

  await none.ready()
  await none._updating

  t.is(none.tag, null, 'a repository with no release tag has nothing to offer')
  await none.close()
})

test('updater - an append rechecks the remote, and a failed build stays pending', async (t) => {
  const dir = await tmp(t)
  const link = `git+pear://${ID}/foo`
  const remote = helper.remoted(ID, ['refs/tags/v2.0.0'])

  const broken = new Repo.Updater({
    repo: helper.making(t, {
      id: ID,
      remote,
      ops: [{ tag: 'error', data: { message: 'the build broke' } }]
    }).repo,
    dir,
    upgrade: link,
    name: helper.bundle('Foo'),
    version: '1.0.0',
    app: path.join(dir, helper.bundle('Foo')),
    delay: 1000
  })

  await broken.ready()
  await once(broken, 'updated')

  const scheduled = once(broken, 'update-scheduled')

  remote.core.emit('append')

  t.ok(await scheduled, 'an append on the remote schedules another check')

  t.ok(broken.release, 'and the release the first check found is still held')

  await t.exception(broken.applyUpdate(), /the build broke/)

  t.is(broken.applied, false, 'a build that failed leaves the release pending')
  t.ok(broken.release, 'and the release is still there to retry')

  await broken.close()

  const empty = new Repo.Updater({
    repo: helper.making(t, { id: ID, remote: helper.remoted(ID, ['refs/tags/v2.0.0']) }).repo,
    dir,
    upgrade: link,
    name: helper.bundle('Foo'),
    version: '1.0.0',
    app: path.join(dir, helper.bundle('Foo'))
  })

  await empty.ready()
  await once(empty, 'updated')
  await t.exception(
    empty.applyUpdate(),
    /no such file or directory|Opening the package/,
    'with nothing built there is nothing to swap in'
  )
  await empty.close()
})

test('updater - the upgrade link and the required options are checked', async (t) => {
  const dir = await tmp(t)

  const unreachable = new Repo.Updater({
    repo: { remote: () => Promise.reject(new Error('no store for it')) },
    dir,
    upgrade: `git+pear://${ID}/foo`,
    name: helper.bundle('Foo')
  })

  await t.exception(unreachable.ready(), /no store for it/, 'a remote it cannot open is an error')

  t.exception(
    () =>
      new Repo.Updater({
        repo: helper.making(t, { id: ID }).repo,
        dir,
        upgrade: `pear://${DRIVE}`,
        name: 'G'
      }),
    /must be a git\+pear/
  )

  t.exception(
    () =>
      new Repo.Updater({
        repo: helper.making(t, { id: ID }).repo,
        dir,
        upgrade: `git+pear://${ID}`,
        name: 'G'
      }),
    /must include a repository name/
  )

  t.exception(() => new Repo.Updater({ dir, upgrade: `git+pear://${ID}/g`, name: 'G' }), /repo/)
  t.exception(() => new Repo.Updater({ repo: {}, upgrade: `git+pear://${ID}/g`, name: 'G' }), /dir/)
  t.exception(() => new Repo.Updater({ repo: {}, dir, name: 'G' }), /upgrade/)
  t.exception(() => new Repo.Updater({ repo: {}, dir, upgrade: `git+pear://${ID}/g` }), /name/)
})

test('drive - install() places an app from a pear:// link', { timeout: 180000 }, async (t) => {
  const host = Repo.current()
  const { bootstrap, key } = await helper.served(t, {
    '/package.json': JSON.stringify({ name: 'foo', version: '3.9.0', bin: { foo: 'cli.js' } }),
    [`/by-arch/${host}/app/${helper.binary('foo')}`]: '#!/bin/sh\necho foo\n'
  })

  const to = await tmp(t)
  const repo = new Repo({ ...(await helper.project(t)), dir: await tmp(t), bootstrap })
  const placed = await helper.ops(repo.install(`pear://${key}`, { confirm: false, to }))

  t.ok(helper.tags(placed).includes('installing'), 'the link is installed as an app')

  const spawned = helper.first(placed, 'script')

  if (spawned === null) {
    t.ok(
      helper.first(placed, 'error').message.includes('pear is not on PATH'),
      'pear owns installing an app from a link, so without it there is nothing to spawn'
    )
  } else {
    t.is(spawned.step, 'install', 'by spawning the install')
    t.ok(
      spawned.command.startsWith(`pear install pear://${key} --to ${to} --dht-bootstrap `),
      `pear owns installing an app from a link: ${spawned.command}`
    )
  }

  await repo.close()
})

test(
  'drive - a link nobody serves is reported, and the run goes on',
  { timeout: 60000 },
  async (t) => {
    const testnet = await createTestnet(3, t.teardown)
    const repo = new Repo({
      ...(await helper.project(t, { toolchain: { node: `pear://${DRIVE}#semver:>=999` } })),
      dir: await tmp(t),
      bootstrap: testnet.bootstrap
    })

    const start = Date.now()
    const asked = await helper.ops(repo.resolve())
    const took = Date.now() - start

    t.ok(
      helper.tags(asked).includes('error'),
      'the installed node is out of range, which is the failure'
    )
    t.ok(
      helper.first(asked, 'unresolved').message.includes('has no /package.json'),
      'and the source that could not be asked for a remedy is reported, with what was wrong'
    )
    t.ok(took < 30000, `answered in ${took}ms, rather than waiting out the 30s a drive is given`)

    await repo.close()
  }
)

test('release - the built-in step collects out/make into a by-arch folder', async (t) => {
  const config = await helper.project(t, { hosts: [...HOSTS, 'android-arm64'] })
  const host = Repo.current()
  const made = path.join(config.root, 'out', 'make', host)

  fs.mkdirSync(made, { recursive: true })
  fs.writeFileSync(path.join(made, helper.binary('fixture')), '#!/bin/sh\necho fixture\n')

  const released = await helper.ops(new Repo(config).release())

  t.absent(helper.tags(released).includes('error'), helper.tags(released).join(' '))
  t.ok(helper.tags(released).includes('releasing'), 'what is about to be mirrored is reported')
  t.ok(helper.tags(released).includes('released'), 'and so is the finished target')

  const target = helper.first(released, 'released').target
  const landed = path.join(target, 'by-arch', host, 'app', helper.binary('fixture'))

  t.ok(fs.existsSync(landed), 'the app lands in the by-arch layout')
  t.ok(fs.existsSync(path.join(target, 'package.json')), 'with package.json beside it')

  const refused = await helper.ops(new Repo(config).release({ hosts: ['ios-arm64'] }))

  t.ok(
    helper.first(refused, 'error').message.includes('is not in'),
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
  const repo = new Repo({ ...(await helper.project(t)), dir, store, swarm })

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
  const remote = new Remote(store.namespace('foo'), 'foo')

  await remote.ready()

  swarm.on('connection', (socket) => store.replicate(socket))
  await swarm.join(remote.discoveryKey, { server: true, client: false }).flushed()

  t.teardown(async () => {
    await swarm.destroy()
    await remote.close()
    await store.close()
  })

  const link = `git+pear://${z32.encode(remote.key)}/foo`
  const repo = new Repo({
    ...(await helper.project(t)),
    dir: await tmp(t),
    bootstrap: testnet.bootstrap
  })

  const read = await repo.remote(link)

  t.ok(read.key.equals(remote.key), 'the remote is the repository the link names')
  t.is(await repo.remote(link), read, 'asking twice returns the same remote')
  t.alike(await read.getAllRefs(), [], 'and it has no refs pushed to it yet')

  await repo.close()

  t.is(repo._remotes, null, 'closing the repo closes the remotes it opened')
})

test(
  'repo - remote() follows resolve to the repo a key stands for',
  { timeout: 180000 },
  async (t) => {
    const testnet = await createTestnet(3, t.teardown)
    const store = new Corestore(await tmp(t))
    const swarm = new Hyperswarm({ bootstrap: testnet.bootstrap })
    const remote = new Remote(store.namespace('foo'), 'foo')

    await remote.ready()

    swarm.on('connection', (socket) => store.replicate(socket))
    await swarm.join(remote.discoveryKey, { server: true, client: false }).flushed()

    t.teardown(async () => {
      await swarm.destroy()
      await remote.close()
      await store.close()
    })

    const stands = ID
    const asked = []
    const repo = new Repo({
      ...(await helper.project(t)),
      dir: await tmp(t),
      bootstrap: testnet.bootstrap,
      resolve: async ({ key, name }) => {
        asked.push({ key: z32.encode(key), name })
        return { key: remote.key }
      }
    })

    const read = await repo.remote(`git+pear://${stands}/foo`)

    t.alike(asked, [{ key: stands, name: 'foo' }], 'the link is offered by key and name')
    t.ok(read.key.equals(remote.key), 'and the remote opened is the one resolve named')

    await repo.close()
  }
)

test('repo - remote() keeps the link when nothing resolves it', { timeout: 180000 }, async (t) => {
  const testnet = await createTestnet(3, t.teardown)
  const store = new Corestore(await tmp(t))
  const swarm = new Hyperswarm({ bootstrap: testnet.bootstrap })
  const remote = new Remote(store.namespace('foo'), 'foo')

  await remote.ready()

  swarm.on('connection', (socket) => store.replicate(socket))
  await swarm.join(remote.discoveryKey, { server: true, client: false }).flushed()

  t.teardown(async () => {
    await swarm.destroy()
    await remote.close()
    await store.close()
  })

  const repo = new Repo({
    ...(await helper.project(t)),
    dir: await tmp(t),
    bootstrap: testnet.bootstrap,
    resolve: async () => null
  })

  const read = await repo.remote(`git+pear://${z32.encode(remote.key)}/foo`)
  t.ok(read.key.equals(remote.key), 'the link names the repo itself, as before')

  await repo.close()
})

test('repo - a drive needs a key, and its package.json has to parse', async (t) => {
  const repo = new Repo({ ...(await helper.project(t)), dir: await tmp(t) })

  await t.exception(repo._drive(null, 'pear://keet'), /read by key, not by alias/)

  const { bootstrap, key } = await helper.served(t, { '/package.json': 'not json at all' })
  const reading = new Repo({ ...(await helper.project(t)), dir: await tmp(t), bootstrap })

  await t.exception(
    reading._driveVersion(z32.decode(key), `pear://${key}`),
    /package.json that is not JSON/
  )

  await repo.close()
  await reading.close()
})

test('repo - an unparseable project package.json names the file', async (t) => {
  const config = await helper.project(t)

  fs.writeFileSync(path.join(config.root, 'package.json'), '{ not json')

  const broken = await helper.ops(new Repo(config).resolve())

  t.ok(
    helper.first(broken, 'error').message.includes('Could not read'),
    'the error names the file and what was wrong with it'
  )
})

test('survey - isPear() on things that are not links, and plan() with no read()', async (t) => {
  t.is(Repo.isPear('file:./local'), false, 'a path is not a pear link')
  t.is(Repo.isPear(''), false, 'and neither is an empty spec')
  t.alike(Repo.survey({}).unmet, [], 'a manifest with no dependencies surveys empty')
  await t.exception(Repo.plan({}, {}), /plan\(\) needs a read/)
})

test('make - a link with no repository name cannot be cloned', async (t) => {
  const config = await helper.project(t)
  const unnamed = await helper.ops(new Repo(config).make(`git+pear://${ID}`, { install: true }))

  t.ok(
    helper.first(unnamed, 'error').message.includes('Could not read a repository name'),
    'the error says the link needs a repository name'
  )
})

test('make - a directory of built binaries is released, then installed', async (t) => {
  const config = await helper.project(t, {}, {}, { bin: { fixture: 'cli.js' } })
  const built = path.join(config.root, Repo.current())
  const to = await tmp(t)
  const host = Repo.current()

  fs.mkdirSync(built, { recursive: true })
  fs.writeFileSync(path.join(built, helper.binary('fixture')), '#!/bin/sh\necho fixture\n')

  const placed = await helper.ops(new Repo(config).make(built, { install: to, hosts: [host] }))

  t.absent(helper.tags(placed).includes('error'), helper.tags(placed).join(' '))
  t.ok(helper.tags(placed).includes('releasing'), 'the directory is released first')
  t.ok(helper.tags(placed).includes('installed'), 'and then installed')
  t.ok(fs.existsSync(path.join(to, helper.binary('fixture'))), 'in the directory asked for')
})

test('make - a release folder is installed without being rebuilt', async (t) => {
  const config = await helper.project(t)
  const to = await tmp(t)
  const host = Repo.current()
  const folder = path.join(config.root, 'release')
  const apps = path.join(folder, 'by-arch', host, 'app')

  fs.mkdirSync(apps, { recursive: true })
  fs.writeFileSync(path.join(apps, helper.binary('fixture')), '#!/bin/sh\necho fixture\n')
  fs.writeFileSync(
    path.join(folder, 'package.json'),
    JSON.stringify({ name: 'fixture', version: '1.0.0', bin: { fixture: 'cli.js' } })
  )

  const placed = await helper.ops(new Repo(config).make(folder, { install: to }))

  t.absent(helper.tags(placed).includes('releasing'), 'a release folder needs no releasing')
  t.ok(fs.existsSync(path.join(to, helper.binary('fixture'))), 'and is installed as it stands')
})

test('make - a project is built, released and installed in one call', async (t) => {
  const host = Repo.current()
  const config = await helper.project(
    t,
    {
      lifecycle: {
        make: ({ dir }) => {
          const made = path.join(dir, 'out', 'make', host)
          fs.mkdirSync(made, { recursive: true })
          fs.writeFileSync(path.join(made, helper.binary('fixture')), '#!/bin/sh\necho fixture\n')
        }
      }
    },
    {},
    { bin: { fixture: 'cli.js' } }
  )

  const to = await tmp(t)
  const placed = await helper.ops(new Repo(config).make(config.root, { install: to }))

  t.absent(helper.tags(placed).includes('error'), helper.tags(placed).join(' '))
  t.ok(
    fs.existsSync(path.join(to, helper.binary('fixture'))),
    'what the make step built is what gets installed'
  )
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

  t.is(Repo.prompt('Continue?', reading(yes), writing), true, "'y' answers yes")
  t.is(Repo.prompt('Continue?', reading(shout), writing), true, 'in any case it is typed in')
  t.is(Repo.prompt('Continue?', reading(no), writing), false, 'anything else answers no')
  t.is(Repo.prompt('Continue?', reading(enter), writing), false, 'Enter takes the N on offer')

  t.is(
    Repo.prompt('Continue?', reading(silent), writing),
    null,
    'and a descriptor with nothing to read is neither'
  )

  const closed = reading(yes)

  fs.closeSync(closed)

  t.is(
    Repo.prompt('Continue?', closed, writing),
    null,
    'nor is one that cannot be read at all, however it was going to answer'
  )

  fs.closeSync(writing)

  t.is(
    fs.readFileSync(out, 'utf8'),
    'Continue? [y/N] '.repeat(6),
    'the prompt is written to the output descriptor, every time it is asked'
  )
  t.is(Repo.terminal(9999, 9999), false, 'a descriptor that is not a tty is not a terminal')
})

test('install - errors when the destination cannot be written', async (t) => {
  const home = await tmp(t)
  const blocker = path.join(await tmp(t), 'blocker')
  const config = await helper.project(t, { home }, {}, { bin: { foo: 'cli.js' } })
  const folder = path.join(config.root, 'release')
  const apps = path.join(folder, 'by-arch', Repo.current(), 'app')

  fs.mkdirSync(apps, { recursive: true })
  fs.writeFileSync(path.join(apps, helper.binary('foo')), '#!/bin/sh\necho foo\n')
  fs.writeFileSync(
    path.join(folder, 'package.json'),
    JSON.stringify({ name: 'foo', version: '1.0.0', bin: { foo: 'cli.js' } })
  )
  fs.writeFileSync(blocker, 'not a directory')

  const broken = await helper.ops(
    new Repo(config).install(folder, { to: path.join(blocker, 'under') })
  )

  t.ok(helper.tags(broken).includes('error'), 'a destination that cannot be made is reported')
  t.absent(helper.tags(broken).includes('placed'), 'and nothing is placed')

  if (helper.windows() === false) {
    const locked = path.join(await tmp(t), 'locked')

    fs.mkdirSync(locked)
    fs.chmodSync(locked, 0o500)

    t.teardown(() => fs.chmodSync(locked, 0o700))

    const refused = await helper.ops(new Repo(config).install(folder, { to: locked }))

    t.ok(
      /Permission denied|EACCES/.test(helper.first(refused, 'error').message),
      'and one this OS denies writing to is named as permission denied'
    )
  }
})

test('release - a mobile app bundle is collected by its app directory name', async (t) => {
  const config = await helper.project(t, { hosts: ['android-arm64'] })
  const made = path.join(config.root, 'out', 'make', 'android-arm64', 'fixture')

  fs.mkdirSync(made, { recursive: true })
  fs.writeFileSync(path.join(made, 'app.bundle'), 'bundle')

  const released = await helper.ops(new Repo(config).release({ hosts: ['android-arm64'] }))

  t.absent(helper.tags(released).includes('error'), helper.tags(released).join(' '))

  const target = helper.first(released, 'released').target
  const app = path.join(target, 'by-arch', 'android-arm64', 'app', 'fixture')

  t.ok(fs.existsSync(path.join(app, 'app.bundle')), 'the bundle lands under the app directory')
  t.is(
    helper.first(released, 'releasing').apps[0].path,
    made,
    'the app path is the app directory, not the host directory'
  )

  const misnamed = path.join(config.root, 'out', 'make', 'android-arm64', 'foo')

  fs.mkdirSync(misnamed, { recursive: true })

  const refused = await helper.ops(new Repo(config).release({ hosts: ['android-arm64'] }))

  t.ok(
    helper.first(refused, 'error').message.includes('fixture'),
    'and a directory not named after the package is refused, naming the name it needed'
  )
})

test(
  'toolchain - a missing tool errors with an install command that installs it',
  { timeout: 180000 },
  async (t) => {
    const host = Repo.current()
    const { bootstrap, key } = await helper.served(t, {
      '/package.json': JSON.stringify({ name: 'foo', version: '3.9.0', bin: { foo: 'cli.js' } }),
      [`/by-arch/${host}/app/${helper.binary('foo')}`]: '#!/bin/sh\necho "foo 3.9.0"\n'
    })

    const link = `pear://${key}`
    const config = await helper.project(t, { toolchain: { foo: `${link}#semver:^3.0.0` } })
    const repo = new Repo({ ...config, dir: await tmp(t), bootstrap })

    t.teardown(() => repo.close())

    const missing = await helper.ops(repo.resolve())
    const why = helper.first(missing, 'error').message

    t.absent(helper.tags(missing).includes('tool'), 'no tool op while the tool is not installed')
    t.ok(why.includes('foo is not installed'), 'the error names the tool and the range it needs')
    t.ok(why.includes('3.9.0'), 'and the version the link holds')

    const remedy = /pear install (\S+)/.exec(why)

    t.ok(remedy, 'and the install command that would fix it')

    const to = await tmp(t)

    process.env.PEAR_INSTALL_NO_PATH = '1'

    const placed = await helper.ops(repo.install(remedy[1], { to }))
    const spawned = helper.first(placed, 'script')

    if (spawned === null) {
      t.ok(
        helper.first(placed, 'error').message.includes('pear is not on PATH'),
        'the remedy is a pear install, so without pear there is nothing to spawn'
      )

      return
    }

    t.absent(helper.tags(placed).includes('error'), helper.tags(placed).join(' '))
    t.is(spawned.step, 'install', 'the remedy command is the spawn')

    const exe = path.join(to, helper.binary('foo'))

    t.ok(fs.existsSync(exe), 'the binary is on disk')

    const PATH = process.env.PATH ?? ''

    process.env.PATH = to + path.delimiter + PATH
    t.teardown(() => {
      process.env.PATH = PATH
    })

    if (helper.windows() === false) {
      t.alike(
        helper.first(await helper.ops(repo.resolve()), 'tool'),
        { tool: 'foo', version: '3.9.0', from: 'host', link },
        'and with it on PATH the toolchain check passes'
      )
    }
  }
)

test('release - prepare runs first, the config travels, and the target is the one configured', async (t) => {
  const target = await tmp(t)
  const host = Repo.current()
  const config = await helper.project(
    t,
    { release: { prepare: 'node record.js', config: 'pear.json', to: target } },
    {
      'record.js': `require('fs').writeFileSync('prepared.txt', 'ran')`,
      'pear.json': JSON.stringify({ name: 'fixture', type: 'desktop' })
    }
  )

  const made = path.join(config.root, 'out', 'make', host)

  fs.mkdirSync(made, { recursive: true })
  fs.writeFileSync(path.join(made, helper.binary('fixture')), '#!/bin/sh\necho fixture\n')

  const released = await helper.ops(new Repo(config).release())

  t.absent(helper.tags(released).includes('error'), helper.tags(released).join(' '))
  t.is(
    helper.first(released, 'preparing').command,
    'node record.js',
    'prepare is spawned by pear-repo'
  )
  t.ok(
    helper.tags(released).indexOf('preparing') < helper.tags(released).indexOf('releasing'),
    'before anything is mirrored'
  )
  t.is(fs.readFileSync(path.join(config.root, 'prepared.txt'), 'utf8'), 'ran', 'and it ran')
  t.is(helper.first(released, 'released').target, target, 'the folder goes where release.to says')
  t.alike(
    JSON.parse(fs.readFileSync(path.join(target, 'pear.json'), 'utf8')),
    { name: 'fixture', type: 'desktop' },
    'and the config it names is copied in beside the manifest'
  )
})

test('release - several hosts are collected in one pass', async (t) => {
  const config = await helper.project(t)

  for (const host of ['linux-x64', 'win32-x64']) {
    const made = path.join(config.root, 'out', 'make', host)

    fs.mkdirSync(made, { recursive: true })
    fs.writeFileSync(path.join(made, host === 'win32-x64' ? 'fixture.exe' : 'fixture'), 'binary')
  }

  const released = await helper.ops(new Repo(config).release({ hosts: ['linux-x64', 'win32-x64'] }))
  const target = helper.first(released, 'released').target

  t.absent(helper.tags(released).includes('error'), helper.tags(released).join(' '))
  t.alike(
    helper.first(released, 'releasing').apps.map((app) => app.host),
    ['linux-x64', 'win32-x64'],
    'both hosts are in the one release'
  )
  t.ok(fs.existsSync(path.join(target, 'by-arch', 'linux-x64', 'app', 'fixture')))
  t.ok(fs.existsSync(path.join(target, 'by-arch', 'win32-x64', 'app', 'fixture.exe')))
})

test('install - with no destination a bin goes where this OS keeps them', async (t) => {
  const home = await tmp(t)
  const config = await helper.project(t, { home }, {}, { bin: { fixture: 'cli.js' } })
  const folder = path.join(config.root, 'release')
  const apps = path.join(folder, 'by-arch', Repo.current(), 'app')
  const was = process.env.SHELL

  fs.mkdirSync(apps, { recursive: true })
  fs.writeFileSync(path.join(apps, helper.binary('fixture')), '#!/bin/sh\necho fixture\n')
  fs.writeFileSync(
    path.join(folder, 'package.json'),
    JSON.stringify({ name: 'fixture', version: '1.0.0', bin: { fixture: 'cli.js' } })
  )

  process.env.SHELL = '/bin/zsh'
  t.teardown(() => {
    process.env.SHELL = was ?? ''
  })

  const placed = await helper.ops(new Repo(config).install(folder))
  const dest = helper.first(placed, 'app').dest
  const dir = path.dirname(dest)

  t.absent(helper.tags(placed).includes('error'), helper.tags(placed).join(' '))
  t.is(path.basename(dest), helper.binary('fixture'), 'the bin is named as this OS names one')
  t.ok(fs.existsSync(dest), 'and lands at the destination reported')
  t.alike(helper.first(placed, 'path'), { dir }, 'whose directory is the one added to PATH')

  if (helper.windows() === false) {
    t.is(dir, path.join(home, '.local', 'bin'), 'which on this OS is .local/bin of the home given')
    t.ok(
      fs.readFileSync(path.join(home, '.zshrc'), 'utf8').includes(dir),
      'written into the profile of the shell this is'
    )
  }
})

test('repo - out is where output and a release go', async (t) => {
  const config = await helper.project(t, { out: 'build' })
  const made = path.join(config.root, 'build', 'make', Repo.current())

  fs.mkdirSync(made, { recursive: true })
  fs.writeFileSync(path.join(made, 'fixture'), 'binary')

  const released = await helper.ops(new Repo(config).release())

  t.absent(helper.tags(released).includes('error'), helper.tags(released).join(' '))
  t.is(
    helper.first(released, 'released').target,
    path.join(config.root, 'build', 'release'),
    'the release is under out, and so is what was collected for it'
  )
})

test('repo - inherit gives a command this process stdio instead of the stream', async (t) => {
  const config = await helper.project(t, {
    inherit: true,
    lifecycle: { make: 'node -e "process.stdout.write(\'\')"' }
  })

  const made = await helper.ops(new Repo(config).make(config.root))

  t.ok(helper.tags(made).includes('script'), 'the command is still reported')
  t.absent(helper.tags(made).includes('output'), 'but its output is not on the stream')
})

test('resolve - hosts are checked, and a resolve command is spawned once without them', async (t) => {
  const config = await helper.project(
    t,
    { lifecycle: { resolve: 'node record.js' } },
    {
      'record.js': `require('fs').writeFileSync('args.txt', process.argv.slice(2).join(' ') || 'none')`
    }
  )

  await helper.ops(new Repo(config).resolve({ hosts: ['linux-x64', 'win32-x64'] }))

  t.is(
    fs.readFileSync(path.join(config.root, 'args.txt'), 'utf8'),
    'none',
    'a resolve command runs once, with no hosts on it'
  )

  const refused = await helper.ops(new Repo(config).resolve({ hosts: ['android-arm64'] }))

  t.ok(
    helper.first(refused, 'error').message.includes('is not in'),
    'but a host the project does not support is still refused'
  )
})

// A tool that is installed and in range is answered from PATH. The source it
// names is asked for a version only to put one in a remedy, so a satisfied
// toolchain reaches no network at all.
test('toolchain - a satisfied tool asks its source nothing', { timeout: 180000 }, async (t) => {
  const { bootstrap, key } = await helper.served(t, {
    '/package.json': JSON.stringify({ name: 'node', version: '99.0.0' })
  })

  const config = await helper.project(t, { toolchain: { node: `pear://${key}#semver:>=1` } })
  const repo = new Repo({ ...config, dir: await tmp(t), bootstrap })

  t.teardown(() => repo.close())

  const asked = await helper.ops(repo.resolve())

  t.absent(helper.tags(asked).includes('error'), helper.tags(asked).join(' '))
  t.is(helper.first(asked, 'tool').tool, 'node', 'the machine has the tool, in range')
  t.absent(helper.tags(asked).includes('offers'), 'and the drive holding 99.0.0 is never read')

  const out = await helper.project(t, { toolchain: { node: `pear://${key}#semver:>=99` } })
  const asking = new Repo({ ...out, dir: await tmp(t), bootstrap })

  t.teardown(() => asking.close())

  const failed = await helper.ops(asking.resolve())

  t.ok(
    helper.first(failed, 'error').message.includes('99.0.0'),
    'out of range, the drive is read for it'
  )
})

test('streams - every method ends with one final, and nothing follows an error', async (t) => {
  const host = Repo.current()
  const config = await helper.project(t, { lifecycle: { make: 'node -e "0"' } })
  const made = path.join(config.root, 'out', 'make', host)
  const folder = path.join(config.root, 'deployment')
  const apps = path.join(folder, 'by-arch', host, 'app')
  const gone = path.join(config.root, 'nope')
  const to = await tmp(t)
  const unbuilt = host === 'win32-x64' ? 'win32-arm64' : 'win32-x64'

  fs.mkdirSync(made, { recursive: true })
  fs.writeFileSync(path.join(made, helper.binary('fixture')), 'binary')
  fs.mkdirSync(apps, { recursive: true })
  fs.writeFileSync(path.join(apps, helper.binary('fixture')), 'binary')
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
      () => new Repo(config).release({ hosts: [unbuilt] }),
      false
    ],
    ['make', () => new Repo(config).make(config.root), true],
    ['make of a path that is not there', () => new Repo(config).make(gone), false],
    ['install', () => new Repo(config).install(folder, { to }), true],
    ['install of a path that is not there', () => new Repo(config).install(gone), false]
  ]

  for (const [what, run, worked] of runs) {
    const all = await helper.ops(run())
    const seen = helper.tags(all)

    t.is(seen.filter((tag) => tag === 'final').length, 1, `${what}: one final`)
    t.is(seen[seen.length - 1], 'final', `${what}: and it is the last op`)
    t.is(helper.first(all, 'final').success, worked, `${what}: which says whether it worked`)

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
  const link = `git+pear://${ID}/foo`
  const remote = helper.remoted(ID, ['refs/tags/v2.0.0'])
  const refs = remote.getAllRefs

  let looks = 0
  let looked = null

  remote.getAllRefs = () => {
    looks++
    if (looked !== null) {
      const resolve = looked
      looked = null
      resolve()
    }
    return refs()
  }

  const look = () => new Promise((resolve) => (looked = resolve))

  const updater = new Repo.Updater({
    repo: helper.making(t, { id: ID, remote }).repo,
    dir,
    upgrade: link,
    name: helper.bundle('Foo'),
    version: '1.0.0',
    app: path.join(dir, helper.bundle('Foo')),
    delay: 1000
  })

  await updater.ready()
  await updater._updating

  t.is(looks, 1, 'opening is one look')
  t.ok(updater._delay < 1000, 'and the delay it will wait is inside the bound it was given')

  const scheduled = once(updater, 'update-scheduled')
  const second = look()

  remote.core.emit('append')
  remote.core.emit('append')

  await scheduled
  await second

  t.is(looks, 2, 'two appends in a row are one look, not two')

  const waiting = once(updater, 'update-scheduled')

  updater._start = Date.now() - 120000 // no longer a recent boot
  updater._delay = 20000

  remote.core.emit('append')

  t.alike(await waiting, [20000], 'an append long after booting waits for the delay')
  t.is(looks, 2, 'so the look it would have made has not happened')

  await updater.close()

  const broken = new Repo.Updater({
    repo: {
      remote: () =>
        Promise.resolve({
          ...helper.remoted(ID, []),
          getAllRefs: () => Promise.reject(new Error('refs gone'))
        })
    },
    dir,
    upgrade: link,
    name: helper.bundle('Foo'),
    version: '1.0.0',
    app: path.join(dir, helper.bundle('Foo')),
    delay: 0
  })

  const [err] = await once(broken, 'error')

  t.is(err.message, 'refs gone', 'a look that throws is an error event, not a throw')

  await broken.close()
})

test(
  'clone - a link is cloned at its tag, built, released and installed',
  { timeout: TIMEOUT },
  async (t) => {
    const served = await helper.repository(t, { fixture: FIXTURE, version: '2.0.0' })
    const installing = await helper.repo(t, { bootstrap: served.bootstrap, confirm: true })
    const to = await tmp(t)

    const placed = await helper.ops(installing.install(served.link, { to }), { approve: true })
    const order = helper.tags(placed)
    const failed = helper.first(placed, 'error')

    t.absent(order.includes('error'), failed === null ? order.join(' ') : failed.message)

    t.is(helper.first(placed, 'selected').ref, 'v2.0.0', 'the link resolved to its newest tag')
    t.is(helper.first(placed, 'selected').id, '2.0.0', 'by the version that tag is')
    t.is(helper.first(placed, 'cloning').ref, 'v2.0.0', 'and that is what git was told to clone')
    t.ok(
      helper.first(placed, 'compiling').dir.endsWith('update'),
      'the clone is built where it landed'
    )
    t.is(helper.first(placed, 'approve').command, 'node make.js', 'which it asked to run first')
    t.ok(
      order.indexOf('compiling') < order.indexOf('approve'),
      'after saying what it was for, in that order'
    )
    t.is(helper.first(placed, 'script').command, 'node make.js', 'by the make step of the config')
    t.ok(
      helper.first(placed, 'script').asked,
      'the command was shown with the question, so it says so'
    )
    t.ok(helper.first(placed, 'releasing').apps.length > 0, 'what it built is collected')
    t.is(helper.first(placed, 'app').version, '2.0.0', 'and placed, at the version in the clone')

    const exe = path.join(to, helper.binary('update'))

    t.ok(fs.existsSync(exe), 'the binary is where it was asked for')

    const ran = spawnSync(exe, [], { encoding: 'utf8', shell: process.platform === 'win32' })

    t.is(ran.status, 0, 'it runs')
    t.is(ran.stdout.toString().trim(), 'update 2.0.0', 'and it is the build of that tag')
  }
)

test(
  'updater - a tag newer than the running app is built from the repository and swapped in',
  { timeout: TIMEOUT, skip: helper.windows() },
  async (t) => {
    const served = await helper.repository(t, { fixture: FIXTURE, version: '2.0.0' })
    const building = await helper.repo(t, { bootstrap: served.bootstrap, confirm: true })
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

    const before = spawnSync(app, [], {
      encoding: 'utf8',
      shell: process.platform === 'win32'
    })
      .stdout.toString()
      .trim()

    await updater.applyUpdate()

    t.is(before, 'update 1.0.0', 'the app that was running was the old one')
    t.is(
      spawnSync(app, [], { encoding: 'utf8', shell: process.platform === 'win32' })
        .stdout.toString()
        .trim(),
      'update 2.0.0',
      'and is now the build of the tag'
    )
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

test(
  'updater - a tag pushed while it watches is the next update',
  { timeout: TIMEOUT, skip: helper.windows() },
  async (t) => {
    const served = await helper.repository(t, { fixture: FIXTURE, version: '2.0.0' })
    const building = await helper.repo(t, { bootstrap: served.bootstrap })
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

    const manifest = path.join(served.work, 'package.json')
    const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'))

    fs.writeFileSync(manifest, JSON.stringify({ ...pkg, version: '3.0.0' }, null, 2) + '\n')

    await helper.git(['commit', '-aqm', '3.0.0'], served.work)
    await helper.git(['tag', 'v3.0.0'], served.work)
    await helper.git(['push', `${served.link}?storage=${served.store}`, '--all'], served.work)
    await helper.git(['push', `${served.link}?storage=${served.store}`, '--tags'], served.work)

    t.ok(await scheduled, 'an append on the repository schedules another check')

    const [release] = await updated

    t.is(release.tag, 'v3.0.0', 'which finds the tag that was just pushed')

    await updater.applyUpdate()

    t.is(
      spawnSync(app, [], { encoding: 'utf8', shell: process.platform === 'win32' })
        .stdout.toString()
        .trim(),
      'update 3.0.0',
      'and builds and swaps in that'
    )
  }
)

test(
  'clone - a repository with no release tag is cloned at the link as given',
  { timeout: TIMEOUT },
  async (t) => {
    const served = await helper.repository(t, { fixture: FIXTURE, version: '2.0.0', tags: [] })
    const installing = await helper.repo(t, { bootstrap: served.bootstrap })
    const to = await tmp(t)

    const loose = await helper.ops(installing.install(served.link, { to }), { approve: true })

    t.absent(helper.tags(loose).includes('error'), helper.tags(loose).join(' '))
    t.absent(helper.tags(loose).includes('selected'), 'there was no tag to select')
    t.is(
      helper.first(loose, 'cloning').link,
      served.link,
      'a link with no pin is the newest it is being served, so git is given it as asked'
    )
    t.is(helper.first(loose, 'app').version, '2.0.0', 'and what is being served is what is built')
    t.ok(
      fs.existsSync(path.join(to, helper.binary('update'))),
      'which builds and places the same as any other'
    )
  }
)

test(
  'clone - a link at a commit id is cloned and built at that commit',
  { timeout: TIMEOUT },
  async (t) => {
    const served = await helper.repository(t, { fixture: FIXTURE, version: '2.0.0', tags: [] })
    const read = spawnSync('git', ['-C', served.work, 'rev-parse', 'HEAD'], { encoding: 'utf8' })
    const sha = read.stdout.toString().trim()
    const short = sha.slice(0, 7)

    const installing = await helper.repo(t, { bootstrap: served.bootstrap })
    const to = await tmp(t)

    const placed = await helper.ops(installing.install(`${served.link}#${short}`, { to }), {
      approve: true
    })
    const failed = helper.first(placed, 'error')

    t.absent(helper.tags(placed).includes('error'), failed === null ? '' : failed.message)
    t.is(helper.first(placed, 'selected').ref, short, 'a commit id is the ref git is given')
    t.is(helper.first(placed, 'selected').id, short, 'and an abbreviation is known by itself')
    t.is(helper.first(placed, 'cloning').ref, short, 'which is what the clone is checked out at')

    const whole = await helper.ops(installing.install(`${served.link}#${sha}`, { to }), {
      approve: true
    })

    t.is(
      helper.first(whole, 'selected').id,
      sha.slice(0, 12),
      'where a commit in full is known by twelve of its characters'
    )

    const exe = path.join(to, helper.binary('update'))

    t.ok(fs.existsSync(exe), 'a commit clones, builds and places as a tag does')

    const ran = spawnSync(exe, [], { encoding: 'utf8', shell: process.platform === 'win32' })

    t.is(ran.status, 0, 'and it runs')
    t.is(ran.stdout.toString().trim(), 'update 2.0.0', 'as the build of that commit')
  }
)

test(
  'clone - a ref is read as a name before it is read as a commit id',
  { timeout: TIMEOUT },
  async (t) => {
    const served = await helper.repository(t, {
      fixture: FIXTURE,
      version: '2.0.0',
      tags: [],
      branches: ['deadbeef']
    })

    const read = spawnSync('git', ['-C', served.work, 'rev-parse', 'HEAD'], { encoding: 'utf8' })
    const sha = read.stdout.toString().trim()

    const installing = await helper.repo(t, { bootstrap: served.bootstrap })
    const to = await tmp(t)

    const named = await helper.ops(installing.install(`${served.link}#deadbeef`, { to }), {
      approve: true
    })
    const failed = helper.first(named, 'error')

    t.absent(helper.tags(named).includes('error'), failed === null ? '' : failed.message)
    t.is(
      helper.first(named, 'selected').id,
      `deadbeef-${sha.slice(0, 12)}`,
      'a branch spelled like a commit id is the branch, and known by both'
    )

    const missing = await helper.ops(installing.install(`${served.link}#nope`, { to }), {
      approve: true
    })

    t.ok(
      helper.first(missing, 'error').message.includes('no branch, tag or commit named nope'),
      'while a ref that is neither is refused as all three'
    )
  }
)
