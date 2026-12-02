const { satisfies, Version, Range } = require('bare-semver')
const { GIT, GIP_HELPER, REMOTE } = require('./constants.js')
const { which, need, capture, output } = require('./spawn.js')
const { gipMissing } = require('./errors.js')

module.exports = class Versions {
  _drive

  constructor(opts = {}) {
    this._drive = opts.drive
    this._storage = opts.storage || null
  }

  // A git+pear:// link is read by the helper, and the only place the helper
  // takes a store from is the link itself. Without one it uses ~/.gip.
  static stored(address, storage) {
    if (storage === null || storage === undefined) return address
    if (address.startsWith(GIT) === false) return address

    return address + (address.includes('?') ? '&' : '?') + 'storage=' + encodeURIComponent(storage)
  }

  static matches(version, range) {
    if (!range) return true

    try {
      return satisfies(Version.parse(version), Range.parse(range))
    } catch (err) {
      throw new Error(`Invalid toolchain range "${range}": ${err.message}`)
    }
  }

  static fits(version, range) {
    try {
      return Versions.matches(version, range)
    } catch {
      return null // the range itself is what is wrong, and that is said where it was declared
    }
  }

  static isRange(text) {
    try {
      Range.parse(text)
      return true
    } catch {
      return false
    }
  }

  static git(address) {
    if (address.startsWith(GIT) && which(GIP_HELPER) === null) {
      throw new Error(gipMissing(GIP_HELPER, 'a git+pear:// link is read through it.'))
    }

    return need('git', 'pear-repo reads a git+pear:// link with it')
  }

  static installed(entry) {
    const version = Versions.host(entry.name)
    const from = entry.scheme === 'npm' ? 'global' : 'host'

    if (version !== null) return { version, from }

    if (entry.scheme === 'npm') {
      const global = Versions.global(entry.tool)
      if (global !== null) return { version: global, from: 'global' }
    }

    return { version: null, from: null }
  }

  static host(name) {
    const exe = which(name)
    if (exe === null) return null

    if (name === 'npm') {
      const text = capture(exe, ['--version']).stdout.trim().split(/\r?\n/).pop()
      return /^\d+\.\d+\.\d+/.test(text || '') ? text : null
    }

    if (name === 'pear') {
      for (const line of capture(exe, ['versions', '--json']).stdout.split(/\r?\n/)) {
        if (line.trim() === '') continue
        try {
          const { tag, data } = JSON.parse(line)
          if (tag === 'runtimes' && data && data.pear) return data.pear
          if (tag === 'platform' && data && data.checkout && data.checkout.version) {
            return data.checkout.version
          }
        } catch {
          continue // one line of several, and the next may be the one
        }
      }
    }

    const hit = /(\d+\.\d+\.\d+)/.exec(capture(exe, [name === 'pear' ? '-v' : '--version']).stdout)
    return hit === null ? null : hit[1]
  }

  static global(name) {
    const npm = which('npm')
    if (npm === null) return null

    const probe = capture(npm, ['ls', '-g', '--depth=0', '--json', name])

    try {
      const { dependencies } = JSON.parse(probe.stdout)
      return dependencies?.[name]?.version ?? null
    } catch {
      return null // npm answered with something that is not its own format
    }
  }

  async offers(entry) {
    if (entry.scheme === 'drive') return this.drive(entry.key, entry.address)
    if (entry.scheme === 'npm') return this.registry(entry.tool, entry.range)

    if (entry.scheme === 'repo') {
      const chosen = await this.resolve(entry.name, {
        git: true,
        address: entry.address,
        key: entry.key,
        semver: null,
        ref: null,
        pin: entry.pin
      })

      return chosen.id
    }

    return null
  }

  async resolve(name, selector) {
    const { git, address, key, semver, ref, pin } = selector

    if (git === false) {
      const version = await this.drive(key, address)

      if (semver && Versions.matches(version, semver) === false) {
        throw new Error(`${name} ${version} at ${address} does not satisfy ${semver}`)
      }

      return { address, id: version || 'unversioned', ref: null }
    }

    if (ref !== null) {
      const commit = await this.commit(name, address, ref)
      return { address, id: `${ref.replace(/[^a-z0-9.]+/gi, '-')}-${commit.slice(0, 12)}`, ref }
    }

    if (semver === null && pin !== null) return { address, id: pin, ref: null }

    const tag = await this.tag(name, address, semver, pin)
    return { address, id: tag.version, ref: tag.tag }
  }

  async registry(name, range) {
    const npm = need('npm', 'pear-repo reads the registry with it')
    const probe = await output(
      npm,
      ['view', range ? `${name}@${range}` : name, 'version', '--json'],
      {
        timeout: REMOTE
      }
    )

    if (probe.status !== 0) return null

    let versions = []

    try {
      const hit = JSON.parse(probe.stdout)
      versions = (Array.isArray(hit) ? hit : [hit]).filter((text) => typeof text === 'string')
    } catch {
      return null // npm answered with something that is not its own format
    }

    let best = null

    for (const text of versions) {
      let parsed

      try {
        parsed = Version.parse(text)
      } catch {
        continue // not a release
      }

      if (best === null || Version.compare(parsed, best) > 0) best = parsed
    }

    return best === null ? null : best.toString()
  }

  async gip(link) {
    const gip = which('gip')
    if (gip === null) return null

    const store = this._storage === null ? [] : ['--storage', this._storage]
    const probe = await output(gip, [...store, 'resolve', link])
    if (probe.status !== 0) return null

    return probe.stdout.trim().split(/\r?\n/).pop() || null
  }

  async commit(name, address, ref) {
    const git = Versions.git(address)
    const at = Versions.stored(address, this._storage)
    const probe = await output(git, ['ls-remote', at, ref, `refs/heads/${ref}`], {
      timeout: REMOTE
    })

    if (probe.status !== 0) throw new Error(`Could not read ${ref} of ${address}`)

    const hit = /^([0-9a-f]{40})\s/m.exec(probe.stdout)

    if (hit === null) throw new Error(`${name}: no branch or tag named ${ref} at ${address}`)

    return hit[1]
  }

  async tag(name, address, range, pin = null) {
    const git = Versions.git(address)
    const at = Versions.stored(address, this._storage)
    const probe = await output(git, ['ls-remote', '--tags', at], { timeout: REMOTE })

    if (probe.status !== 0) throw new Error(`Could not list tags of ${address}`)

    let best = null

    for (const line of probe.stdout.split(/\r?\n/)) {
      const ref = /refs\/tags\/(.+?)(\^\{\})?$/.exec(line)
      if (ref === null) continue

      const tag = ref[1]
      let parsed

      try {
        parsed = Version.parse(tag.replace(/^v/, ''))
      } catch {
        continue // not a release tag
      }

      if (range && Versions.matches(parsed.toString(), range) === false) continue
      if (best === null || Version.compare(parsed, best.parsed) > 0) {
        best = { tag, version: parsed.toString(), parsed }
      }
    }

    if (best === null) {
      throw new Error(
        `${name}: no release tag${range ? ` satisfying ${range}` : ''} found at ${address}` +
          (pin === null
            ? ''
            : ` — the link is pinned to ${pin}, so only tags that existed then are visible`)
      )
    }

    return best
  }

  drive(key, address) {
    return this._drive(key, address)
  }
}
