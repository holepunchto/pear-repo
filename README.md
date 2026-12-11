# pear-repo

> Build, install, OTA update applications from source.

Git-source-driven equivalent of [pear-runtime](https://github.com/holepunchto/pear-runtime).

## OS Support

- MacOS
- Linux
- Windows

## Install

```sh
npm install pear-repo
```

## Features

- Git-driven Peer-to-Peer Over-the-Air (P2P OTA) updates
- Toolchain and dependency resolution over the swarm
- Builds releases into the `by-arch` layout (via [pear-build](https://github.com/holepunchto/pear-build))
- Application installation and `PATH` management

## Usage

Compile an application from a `git+pear://` link to a Git repository:

```js
const Repo = require('pear-repo')

const repo = new Repo({ ...require('./pear.json').make, root, confirm: false })

for await (const { tag, data } of repo.make('git+pear://<key>/my-app', { install: true })) {
  console.log(tag, data)
}

// be sure to await repo.close() during process teardown
await repo.close()
```

Listen for releases on a source `git+pear://` link to a Git repository. Always updates to latest SemVer Git tag.

```js
const pkg = require('./package.json')

const repo = new Repo({ ...require('./pear.json').make, dir, confirm: false })

const updater = new Repo.Updater({
  repo, // current repo
  dir, // where the updater keeps state
  upgrade: pkg.upgrade, // git+pear://<key>/<repo>
  version: pkg.version,
  name: 'Gear.app',
  app: '/path/to/the/running/app'
})

updater.on('error', console.error) // network and build errors
updater.on('updated', async ({ version }) => {
  console.log('update to', version)
  await updater.applyUpdate() // builds it, then swaps it in
})

// the updater is the caller's to close
await updater.close()
```

## API

#### `const repo = new Repo(opts)`

- `opts.root` – (optional) Project directory. `package.json` is read from it. Defaults to cwd.
- `opts.confirm` – (optional) Ask before spawning a declared command. Default on. The question is an `{ tag: 'approve' }` op whoever reads the stream answers — see [Approving a command](#approving-a-command). Off, spawns get `PEAR_MAKE_CONFIRM=0`. A command that starts with `opts.invocation` is the caller re-entering itself, so it is never asked — consent to run it was already given by running it.
- `opts.ask` – (optional) `({ what, command, cwd }) => Boolean` — answer the confirmation here instead of on the stream. Anything but `true` declines.
- `opts.inherit` – (optional) Give a spawned command this process's stdio instead of the stream.
- `opts.toolchain` – (optional) Tool name → entry. Nothing declared is nothing asserted.
- `opts.lifecycle` – (optional) `resolve`, `make`, `release`, `resolveMet`, `resolveUnmet`. See [Lifecycle](#lifecycle).
- `opts.invocation` – (optional) Base command for error message user hints (e.g. `pear make`)
- `opts.hosts` – (optional) What the project supports. Absent refuses none.
- `opts.out` – (optional) Where output and a release go, relative to `root`. Defaults to `out`.
- `opts.release` – (optional) `{ to, prepare, config }`.
- `opts.label` – (optional) output label
- `opts.dir` – (optional) Where pear-repo keeps state. Default: `<pear>/gc/<token>/pear-repo`.
- `opts.storage` – (optional) The gip store a `git+pear://` link is read and cloned through. Defaults to `~/.gip`, the one gip itself uses.
- `opts.home` – (optional) The home directory an install places into, for the destinations this OS keeps apps and binaries in. Defaults to the user's.
- **`store`** - (optional) pass a [Corestore](https://github.com/holepunchto/corestore) to use instead of its own. If passed `swarm` must also be passed. The `store` should be replicated over the `swarm`.
- **`swarm`** - (optional) pass a [Hyperswarm](https://github.com/holepunchto/hyperswarm) to be used for swarming. If passed `store` must also be passed. The `store` should be replicated over the `swarm`.
- `opts.resolve` – (optional) `({ key, name }) => { key, fork?, length? } | null` — asked before a `git+pear://` link is opened, so a link whose key stands for whoever publishes the repo rather than for the repo itself can be followed to the core it names. Returning nothing opens the link as given. `fork` and `length` pin the resolved core; without a `length` it stays live.

Updates are not a repo option. An [Updater](#the-updater) is made with the repo it builds with.

#### `Stream <pear-opstream> = repo.resolve(opts = {})`

Version compatibility check for tool dependencies declared in `opts.toolchain`. Surveys dependencies to determines whether pure peer-to-peer install is possible.

- `opts.unmet` – (optional) The command for an unmet tree this run, overrides `opts.lifecycle.resolveUnmet`.
- `opts.met` – (optional) The command for a met tree this run, overrides `opts.lifecycle.resolveMet`.
- `opts.hosts` – (optional) Checked against what the project supports. A declared `resolve` command is spawned once either way, without them.

- `{ tag: 'tool', data }` — per tool in `opts.toolchain` found installed and in range
- `{ tag: 'unresolved', data }` — a failing tool's source could not be reached for a remedy
- `{ tag: 'surveyed', data: { pear, unmet, total } }` — the `package.json` dependencies, counted
- `{ tag: 'blocked', data }` — per missing `.npmrc` key or `git-remote-git+pear` helper, when the tree holds a pear link
- `{ tag: 'approve', data }` — consent for the command about to be spawned, with `opts.confirm` on
- `{ tag: 'script', data }` + `{ tag: 'output', data }` — `lifecycle.resolveMet` or `resolveUnmet` spawned, and its output
- `{ tag: 'met', data: { tools } }` — every declared tool is installed and in range, and the dependency tree is in place. Last op before `final` on a resolve that passed
- `{ tag: 'error', message }` — a tool missing or out of range, or a blocked tree; nothing further runs
- `{ tag: 'final', data }` — done

#### `Stream <pear-opstream> = repo.release(opts = {})`

pear-build over the per-host directories, or the declared command.

- `opts.paths` – (optional) Directories to collect, each named after its host. Default: `<out>/make/<host>`.
- `opts.hosts` – (optional) Hosts to collect from `<out>/make`. Defaults to this host.
- `opts.to` – (optional) Where the deployment folder goes, instead of `release.to`. An error when the `release` step is a declared command, which writes where it writes.

- `{ tag: 'approve', data }` — consent for each command about to be spawned, with `opts.confirm` on
- `{ tag: 'preparing', data }` + `{ tag: 'output', data }` — `release.prepare` spawned, and its output
- `{ tag: 'script', data }` + `{ tag: 'output', data }` — a declared `lifecycle.release` command, in place of the built-in
- `{ tag: 'releasing', data: { target, apps } }` — what pear-build is about to mirror, and where
- `{ tag: 'mirrored', data: { from, to } }` — per app mirrored into the `by-arch` layout
- `{ tag: 'released', data: { target, apps } }` — the deployment folder is complete
- `{ tag: 'error', message }` — nothing built for a host, or `opts.to` against a declared command
- `{ tag: 'final', data }` — done

#### `Stream <pear-opstream> = repo.make(source = '.', opts = {})`

A path or a `git+pear://` link, built — with `install`, placed. See [make](#make).

- `opts.install` – (optional) `true` places it where this OS puts apps, a string places it there. Absent builds without keeping it, which a link refuses.
- `opts.ref` – (optional) The branch, tag or commit to clone, unless the link resolves to one of its own.
- `opts.hosts` – (optional) Hosts to build and collect for. Defaults to this host.
- `opts.target` – (optional) Which targets to build. Not read here: it travels to the `make` step, whose own to name.

A link clones first. Then `resolve` — which a path runs too, where its tree is declared and not
installed — followed by `make` and `release`, so their objects come through as well:

- `{ tag: 'selected', data: { link, ref, id } }` — the link resolved to a tag or ref
- `{ tag: 'cloning', data: { link, ref, dir } }` + `{ tag: 'output', data }` — git clone, and its output
- …everything [`resolve`](#stream-pear-opstream--reporesolveopts--) emits
- `{ tag: 'compiling', data: { dir, host } }` — the build is starting
- `{ tag: 'approve', data }` — consent for the `make` command, with `opts.confirm` on
- `{ tag: 'script', data }` + `{ tag: 'output', data }` — the `lifecycle.make` command, where it is one
- …everything [`release`](#stream-pear-opstream--reporeleaseopts--) emits, and with `install`, everything [`install`](#stream-pear-opstream--repoinstallsource-opts--) emits
- `{ tag: 'error', message }` — a link without `install`, a path that is no project, or a failed step
- `{ tag: 'final', data }` — done

#### `Stream <pear-opstream> = repo.install(source, opts = {})`

Put an app on this system. A path or a `git+pear://` link is a repository: resolved, built,
released and placed — unless the release is already there, which is placed as it stands. A
`pear://` link is a published app. See [install](#install).

- `opts.to` – (optional) Where the app goes, instead of where this OS puts apps.

A repository emits everything [`make`](#stream-pear-opstream--repomakesource---opts--) emits
first. The placing itself:

- `{ tag: 'installing', data: { target, to } }` — what is being placed, and where
- `{ tag: 'app', data: { app, name, version, upgrade, dest } }` — per binary or app container placed
- `{ tag: 'path', data: { dir } }` — a directory added to `PATH`: the shell profile, or the Windows user `Path`
- `{ tag: 'placed', data: { success, installed, exists } }` — how many landed, and the destinations already occupied. A folder placed from disk; a `pear://` link is spawned out to `pear install`, which reports as `script` and `output`
- `{ tag: 'installed', data: { target, to } }` — done placing
- `{ tag: 'error', message }` — an occupied destination, or nothing built for this host
- `{ tag: 'final', data }` — done

Every `opts` reaches the [lifecycle](#lifecycle) steps a method runs: a function step is called
with them, and a command step takes `--host` from `hosts`. `make` sets `paths` and `to` on the
`release` it runs itself, so those are its own to pass on.

#### `await repo.ready()`

Opens it. A `ReadyResource`: idempotent, awaited once.

#### `await repo.close()`

Releases the store, the swarm and its own `gc` entry. Do this when closing the app.

#### `const remote = await repo.remote(link)`

A [gip](https://github.com/holepunchto/gip-remote) `Remote` for a `git+pear://` link — the
repository's git objects, in process, on the corestore and swarm this `Repo` owns. Opened on first
ask, cached by link, closed by `close()`. The toolchain and a clone read a repository through the
`git-remote-git+pear` helper instead; this is for reading one without git.

#### `const updater = new Repo.Updater(opts)`

An updater that builds with the `repo` it is passed. See [The updater](#the-updater).

#### Statics

- Hosts: `Repo.HOSTS`, `Repo.current()`, `Repo.assertHost()`
- Entries: `Repo.parse()`, `Repo.declared()`, `Repo.linked()`, `Repo.isPear()`, `Repo.isLink()`, `Repo.matches()`, `Repo.fits()`
- Messages: `Repo.describe()`, `Repo.remedy()`, `Repo.advice()`
- Errors: `Repo.Error` — the [pear-errors](https://github.com/holepunchto/pear-errors) class this package throws through, with its own codes on it and `Repo.Error.known()` listing them
- Dependency walk: `Repo.survey()`, `Repo.plan()`
- Steps: `Repo.reentered(step, root)` — whether this process is already that step, for that project
- Terminal: `Repo.terminal()` — stdin and stdout are both a tty, `Repo.prompt(question)` — ask it there, synchronously, on the terminal device rather than an inherited descriptor that may not wait. `true`, `false`, or `null` for a question that could not be put, which is not an answer. The two halves of answering an `{ tag: 'approve' }` op from a terminal

Nothing else is exported. No `toolchain()` — it is the first half of `resolve`.

## Streams

Every method returns `{ tag, data }` operation objects, via [pear-opstream](https://github.com/holepunchto/pear-opstream) — the shape Pear's sidecar operations use, so a CLI, `--json` or an app's own UI all render the one stream.

- A logical failure is an `{ tag: 'error' }` object, not a throw
- Exactly one `{ tag: 'final' }` ends every stream

An error op carries `data.message` to show, `data.code` to branch on, and `data.info` — the facts
the message was written from, named: a `host` and the `hosts` it could have been, a `dir`, a
`command` and its `step`, a `tool` with its `range` and `version`. The codes are
[pear-errors](https://github.com/holepunchto/pear-errors) codes, plus `ERR_DECLINED`,
`ERR_UNSATISFIED`, `ERR_STEP_MISSING` and `ERR_STEP_REENTERED`, which this package adds.
`Repo.Error.known()` lists them all.

```
{ tag: 'tool', data: { tool: 'npm', version: '11.21.3', from: 'global' } }
{ tag: 'surveyed', data: { pear: 0, unmet: 43, total: 43 } }
{ tag: 'script', data: { command: 'npm install', step: 'dependencies' } }
{ tag: 'final', data: { success: true } }
```

### Approving a command

With `opts.confirm` on and no `opts.ask`, consent for a declared command is asked for on the
stream, where the work is, so the question cannot arrive ahead of the op that introduces it.
Nothing is written to this process's stdout.

```
{ tag: 'compiling', data: { dir, host: 'darwin-arm64' } }
{ tag: 'approve', data: { what: 'make', command: 'npm run make', cwd, answer } }
{ tag: 'script', data: { command: 'npm run make', step: 'make', asked: true } }
```

- `data.answer(true)` spawns it. Anything else declines, and the stream errors there
- Whoever reads the stream has to call `answer`, or the run waits on it. Leaving — a `break`, a
  `destroy`, a close — declines what was asked
- `asked` on the `script` or `preparing` that follows says the command has already been shown, so
  a consumer rendering the question does not print the command again
- `what` is the step: `make`, `release`, `prepare`, `dependencies`, or a function step's own label

## Lifecycle

The make lifecycle is `resolve -> make -> release`.

`resolve` and `release` are pear-repo's own work: the dependency tree, and the `by-arch` layout.

Compiling is not. `make` has no default — a project declares how it builds.

Declaring any step replaces pear-repo's own: a line to spawn, or a function to call.

The `resolveUnmet` step occurs if dependency tree isn't 100% git+pear:// based - that means every dependency in `package.json` and all the sub-dependencies must be git+pear:// links for `resolveUnmet` not to fire.

The `resolveMet` step is the other branch: it occurs when the tree is 100% git+pear:// based. One or the other runs, never both.

A `lifecycle` key is a step or a tree command, and they take different values:

| Key                          | Values                                      |
| ---------------------------- | ------------------------------------------- |
| `resolve`, `make`, `release` | `({ dir, shell }) => {}`, `String`, `false` |
| `resolveMet`, `resolveUnmet` | `String`, `false`                           |

- `({ dir, shell }) => {}` - hook for a step. Also handed `confirm`, `push` and the call's own `opts`. `shell(command, label)` spawns like any other command: asked for, and on the stream.
- `String` - a shell line, run in the project directory.
- `false` - nothing runs. Absent and `null` are the same, except where a step has a built-in.

A tree command is the line the built-in `resolve` ends on, not a step, so it takes no function —
one passed here is refused rather than handed to a shell.

```js
lifecycle: {
  resolve: './scripts/resolve.sh',
  resolveMet: false,
  resolveUnmet: 'npm install',
  make: ({ dir, shell }) => shell('npm run make', 'make-wrapper-script'),
  release: 'npm run release'
}
```

### Stream `repo.step(command, what[, opts])`

Run one command as a step of this repo's own flow, for a caller that needs a step pear-repo does not
declare — a tool it must fetch before a build can start, say.

- `command` – the line to run, as a step line is run: through the shell, with its output streamed
- `what` – the step name, reported as `{ tag: 'script', data: { step: what } }`
- `opts.root` – (optional) where to run it. Defaults to `opts.root` of the repo
- `opts.env` – (optional) extra environment for it
- `opts.host` – (optional) the host it is for, carried on the op
- `opts.asked` – (optional) `true` when consent was already taken for this exact command, so it is
  not asked again and the op carries `asked: true` for a caller that has already shown the line

It is a step in every respect, so it asks for consent with `opts.confirm` on, reports as `script`
and `output`, and marks `PEAR_REPO_STEP` for it — see [Approving a command](#approving-a-command)
and [Re-entering a command step](#re-entering-a-command-step).

```js
for await (const { tag, data } of repo.step(`pear install ${link}`, 'gip')) {
  if (tag === 'approve') data.answer(true)
}
```

### Re-entering a command step

A step line can end up calling pear-repo again: `lifecycle.release = 'npm run release'`, where that
script releases through pear-repo. Passing the same line again spawns the same script, for ever.

So don't pass the line when already inside that step:

```js
const inside = Repo.reentered('release', root)

const repo = new Repo({
  root,
  lifecycle: { release: inside ? null : 'npm run release' }
})
```

`null` leaves the step to pear-repo, which collects the folder itself. `resolve` is the same.

`make` has no pear-repo default, so hand over the caller's own compile instead of `null`:

```js
lifecycle: {
  make: inside ? (opts) => compile(opts) : 'npm run make'
}
```

Inside the step, `lifecycle.release = 'npm run release'` collects instead of spawning, while `lifecycle.make` will throw if a function isn't supplied for this case.

## toolchain

```
<scheme>:<locator>#semver:<range>
```

| Entry                                 | Means                                                                               |
| ------------------------------------- | ----------------------------------------------------------------------------------- |
| `host:#semver:>=10`                   | The machine's own copy. `host:>=10` says the same.                                  |
| `npm:#semver:^1.7.0`                  | By npm, under the key's own name.                                                   |
| `npm:other-name#semver:^1.7.0`        | By npm, under another name.                                                         |
| `pear://<key>#semver:^3.7.0`          | By `pear install`.                                                                  |
| `git+pear://<key>/tool#semver:^1.2.3` | By `pear make install`.                                                             |
| `^1.7.0`                              | Shorthand: `host:` for `npm`, `pear`, `node` and `git`, `npm:` for everything else. |

**Nothing is fetched.** The scheme is for provenance and remedy only.

**A scheme is only asked to explain a failure**: a tool that is installed and in range is a `PATH` read and nothing more. A tool that is not gets its source asked for a version to name in the remedy — the registry by `npm view`, a drive by its `package.json` over the swarm, a repo by its tags.

Selectors: `fork.length` pins that exact state, a bare link is the newest release tag, `#semver:^1.2.3` selects a tag pinned or not, `#main` is whatever it points at.

`git+pear://` is read through gip: git finds `git-remote-git+pear`, npm takes `git+pear` as its git. A missing helper is named with the link to install it, not left as git's unknown transport.

[pear-link](https://github.com/holepunchto/pear-link) parses it and nothing else — `git+pear://` is `pear://` with a prefix on the front, so the prefix comes off and goes back on. A key it cannot read is no link: a declaration to fix in a toolchain entry, npm's answer in a dependency.

## make

```js
repo.make('.', { hosts, target }) // build the project here
repo.make('.', { hosts, target, install: true }) // and keep it, where this OS puts apps
repo.make(link, { hosts, target, install: dir }) // clone first, and keep it there
```

- A path builds where it is. A `git+pear://` link is resolved, cloned at whatever that chose, resolved again.
- Either way a project with dependencies declared and no `node_modules` is resolved before it is built — a tree that is already installed is the one it builds with, and is left alone.
- `install` decides whether the build is kept: `true` for where this OS puts apps, a string for a directory. It adds a `release`, whose deployment folder is then placed.
- A clone is discarded on success only, so a failed build is there to look at.
- A path that is no project is taken as it stands: a per-host directory of binaries is released and installed, a deployment folder installed. Both need `install`.

## install

Compile & install onto system from peer-to-peer git repo

```js
repo.install('git+pear://<key>/repo') -> stream
```

Compile & install onto system from disk:

```js
repo.install('./from/path')  -> stream
```

Install a deployment folder as it stands:

```js
repo.install('./out/release')  -> stream
```

Install a compiled app:

```js
repo.install('pear://<key>')  -> stream
```

Install to a destination:

```js
repo.install(from, { to: dir })  -> stream
```

- A path or a `git+pear://` link is a repository: `install` is `make` with a destination, so the lifecycle, the consent and the stream are a build's.
- A folder holding `by-arch` is a release, and is placed with nothing resolved or built. Same source, same call — whether it compiles depends on whether the release is there.
- A `pear://` link is placed by spawning `pear install`, with `--to` when a destination is given and `--dht-bootstrap` when `opts.bootstrap` is set. pear owns installing an app from a link, so the command is shown and consented to like any other spawn, and its output arrives as `output` ops rather than as `app` and `path`.
- A deployment folder is read from disk and placed here, since `pear install` takes a link.
- `bin` entries go where this OS keeps binaries on `PATH`: `~/.local/bin`, or `%LOCALAPPDATA%\Programs\<app>`.
- The app goes to `~/Applications`, the AppImage directory, or the MSIX store.
- Nothing is overwritten: an occupied destination errors, naming what to remove.

## Updates

Listen for updates with the repo that builds them:

```js
const repo = new Repo({
  ...require('./pear.json').make, // lifecycle.make, lifecycle.release — the project's own scripts
  dir,
  confirm: false
})

const updater = new Repo.Updater({
  repo,
  dir,
  upgrade: pkg.upgrade,
  version: pkg.version,
  name: 'Gear.app',
  app: '/path/to/the/running/app'
})

updater.on('updated', ({ version }) => {}) // a semver tag newer than this build
await updater.applyUpdate() //             builds it with repo.make, then swaps it in
```

The repo holds no updater and readies and closes none: an updater is readied and closed by
whoever made it.

### Updater options

- `repo` – (required) The repo an update is built with, by `repo.make()`, and read on, by `repo.remote()`.
- `upgrade` – (required) `git+pear://` link to the project's repository, including a repository name.
- `name` – (required) The `productName` of the app.
- `dir` – (required) Where the updater keeps state.
- `version` – (optional) Current app version; decides if a tag is newer. Defaults to `0.0.0-0`.
- `app` – (optional) Path to the app bundle (for bundled apps; used with `applyUpdate()`).
- `bundled` – (optional) Whether the app is bundled. Defaults to `!!app`.
- `updates` – (optional) Set to `false` to opt out of updates.
- `delay` – (optional) Upper bound on the randomized check delay. Defaults to 1h.
- `skipUpdate` – (optional) A predicate to hold an update back.

### Updater API

#### `const release = await updater.check()`

Resolves the newest release tag now, instead of waiting for the next scheduled check, and returns the pending release — `{ tag, version, link }`, or `null` when the repository has no release tags. Emits `updated` if the tag moved.

A check already in flight is joined rather than raced, so calling this alongside the scheduled one runs it once. A newer tag replaces the pending release, which is what `applyUpdate()` builds: that makes it the way to retry a failed build against a fix pushed since, rather than against the release that failed.

#### `await updater.applyUpdate()`

Builds the pending update and swaps it in. Resolves once the running app is replaced. A no-op unless a newer tag was seen and the app is `bundled`.

#### Events

| Event              | Fires with                                              |
| ------------------ | ------------------------------------------------------- |
| `updated`          | `{ tag, version, link }` — a tag newer than this build. |
| `update-scheduled` | The delay, in ms, before the next check.                |
| `building`         | `{ tag, version, link }` — a build has started.         |
| `build-progress`   | `{ phase, ...data }` — a step of that build.            |
| `build-output`     | The spawned command's output.                           |
| `built`            | `{ version }` — the build finished.                     |
| `error`            | A network or build error.                               |

## Releasing Updates

An update is a git tag. Nothing to stage, nothing to seed: the repository is the distribution.

Install the gip helper, which git finds for a `git+pear://` url:

```sh
pear install pear://gipjk71nbuj3zasm4ywczb93zqk5xbfup16c6d5j8w8yeja4ob6o
```

Put the repository's `git+pear://` link in `package.json` `upgrade` — that is what a build watches. Then tag:

```sh
npm version patch
git push origin main --tags
```

A bundled app on a lower version sees the append and has a build of the newest semver tag ready to apply. Tags that are not semver are skipped.

`release` produces the layout `install` places — here for a first install, on each client for an update:

```
/package.json
/by-arch
  /[...platform-arch]
    /app
```

## LICENSE

Apache-2.0
