const path = require('path')
const fsp = require('fs/promises')
const fsx = require('fs-native-extensions')
const ReadyResource = require('ready-resource')
const { GitPearLink } = require('gip-remote')
const z32 = require('z32')
const semver = require('bare-semver')
const debounceify = require('debounceify')
const { isWindows } = require('which-runtime')

module.exports = class Updater extends ReadyResource {
  constructor(opts = {}) {
    super()
    this.updates = opts.updates !== false
    if (!opts.repo) throw new Error('repo required')
    if (!opts.dir) throw new Error('dir required')
    if (!opts.upgrade) throw new Error('upgrade link required')
    if (!opts.name) throw new Error('name required')

    this.repo = opts.repo
    this.dir = opts.dir
    this.version = opts.version || '0.0.0-0'
    this.app = opts.app
    this.name = opts.name
    this.bundled = opts.bundled || !!this.app
    this.skipUpdate = opts.skipUpdate || null

    if (!opts.upgrade.startsWith('git+pear:')) {
      throw new Error('upgrade must be a git+pear:// link')
    }
    this.link = opts.upgrade
    const parsed = GitPearLink.parse(opts.upgrade)
    this.repository = parsed.pathname?.split('/')[1] || null
    if (!this.repository) throw new Error('upgrade link must include a repository name')

    this.remote = null
    this.tag = null

    this._start = Date.now()
    this._bootGracePeriod = 60000

    this.release = null
    this.next = null
    this.nextVersion = null
    this.building = false
    this.updated = false
    this.applied = false

    this._defaultDelay = 3_600_000 // defaults to 1h
    this._delay = Math.floor(
      Math.random() * (Number.isInteger(opts.delay) ? opts.delay : this._defaultDelay)
    )
    this._scheduledUpdate = null

    this._debouncedUpdate = debounceify(() => {
      this._updating = this._update().catch((err) => this.emit('error', err))
      return this._updating
    })

    this.ready().catch(noop)
  }

  async _open() {
    this.remote = await this.repo.remote(this.link)

    if (!this.updates) return

    if (this.bundled) {
      await fsp.rm(path.join(this.dir, 'pear-repo/next'), {
        recursive: true,
        force: true
      })

      this._debouncedUpdate()

      this.remote.core.on('append', () => {
        if (this._scheduledUpdate !== null) clearTimeout(this._scheduledUpdate)
        const recentBoot = Date.now() - this._start <= this._bootGracePeriod
        this._scheduledUpdate = setTimeout(
          () => {
            this._debouncedUpdate()
          },
          recentBoot ? 0 : this._delay
        )
        this.emit('update-scheduled', this._delay)
      })
    }
  }

  async _close() {
    if (this._updating) await this._updating
    if (this._scheduledUpdate) clearTimeout(this._scheduledUpdate)
  }

  async check() {
    await this.ready()
    await this._debouncedUpdate()
    return this.release
  }

  async applyUpdate() {
    if (!this.updated || this.applied || !this.bundled) return
    this.applied = true

    try {
      await this._build()

      this.emit('build-progress', { phase: 'swapping', version: this.nextVersion })

      const nextApp = path.join(this.next, this.name)

      if (isWindows) {
        if (!this.name.endsWith('.msix')) {
          throw new Error(`extension of ${this.name} not supported`)
        }
        const MSIXManager = require('msix-manager') // require must be here for platform compatibility
        await new MSIXManager().addPackage(nextApp, { forceUpdateFromAnyVersion: true })
      } else {
        await fsx.swap(nextApp, this.app)
      }

      await fsp.rm(this.next, { recursive: true, force: true })
    } catch (err) {
      // The release is still pending, so let it be retried
      this.applied = false
      throw err
    }
  }

  async _build() {
    const release = this.release
    if (release === null) throw new Error('no pending release to build')

    const next = path.join(this.dir, 'pear-repo/next', release.tag)
    await fsp.rm(next, { recursive: true, force: true })
    await fsp.mkdir(next, { recursive: true })

    this.building = true
    this.emit('building', { tag: release.tag, version: release.version, link: release.link })

    const link = release.link

    for await (const { tag, data } of this.repo.make(link, {
      ref: release.tag,
      install: next
    })) {
      if (tag === 'approve') data.answer(true)

      if (tag === 'output') this.emit('build-output', data)
      else if (tag === 'error') throw new Error(data.message)
      else this.emit('build-progress', { phase: tag, ...data })
    }

    this.next = next

    this.nextVersion = (await this._builtVersion(next)) || release.version

    this.building = false
    this.emit('built', { version: this.nextVersion })
  }

  async _update() {
    if (!this.updates || this.closing) return
    if (this.skipUpdate && (await this.skipUpdate())) return

    await this.remote.update().catch(() => {})

    const release = await this._latestRelease()
    if (release === null) return

    const current = semver.Version.parse(this.version)
    if (current.compare(semver.Version.parse(release.version)) >= 0) return
    if (this.release && this.release.tag === release.tag) return

    this.release = release
    this.updated = true
    this.emit('updated', { tag: release.tag, version: release.version, link: release.link })
  }

  async _latestRelease() {
    const refs = await this.remote.getAllRefs()
    let best = null

    for (const { ref } of refs) {
      if (!ref.startsWith('refs/tags/')) continue
      const tag = ref.slice('refs/tags/'.length)
      let parsed
      try {
        parsed = semver.Version.parse(tag.replace(/^v/, ''))
      } catch {
        continue // not a release tag
      }
      if (best === null || parsed.compare(best.parsed) > 0) {
        best = { tag, version: tag.replace(/^v/, ''), parsed }
      }
    }

    this.tag = best === null ? null : best.tag
    if (best === null) return null

    const key = z32.encode(this.remote.key)
    const fork = this.remote.core.fork || 0
    const length = this.remote.core.length

    return {
      tag: best.tag,
      version: best.version,
      length,
      link: `git+pear://${fork}.${length}.${key}/${this.repository}`
    }
  }

  async _builtVersion(next) {
    try {
      const manifest = await fsp.readFile(path.join(next, 'package.json'), 'utf8')
      return JSON.parse(manifest).version || null
    } catch {
      return null
    }
  }
}

function noop() {}
