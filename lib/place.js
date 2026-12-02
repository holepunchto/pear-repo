const fs = require('fs')
const os = require('os')
const path = require('path')
const process = require('process')
const { isMac, isLinux, isWindows } = require('which-runtime')
const { capture } = require('./spawn.js')
const { HOSTS } = require('./constants.js')
const { ERR_NOT_FOUND, ERR_DIR_NONEMPTY, ERR_OPERATION_FAILED } = require('./errors.js')

const SHELLS = {
  zsh: ['.zshrc', '.zprofile'],
  bash: isMac ? ['.bash_profile', '.bashrc', '.profile'] : ['.bashrc', '.bash_profile', '.profile'],
  fish: ['.config/fish/config.fish'],
  ksh: ['.kshrc', '.profile'],
  tcsh: ['.tcshrc', '.cshrc'],
  csh: ['.cshrc', '.tcshrc'],
  sh: ['.profile']
}

function readJSON(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    throw ERR_OPERATION_FAILED(`Could not read ${file}: ${err.message}`, {
      file,
      reason: err.message
    })
  }
}

function move(src, dst) {
  try {
    fs.renameSync(src, dst)
  } catch (err) {
    if (err.code === 'ENOENT') return // nothing there to move, which is the state asked for
    if (err.code !== 'EXDEV') throw err
    fs.cpSync(src, dst, { recursive: true })
    fs.rmSync(src, { recursive: true, force: true })
  }
}

function noop() {}

module.exports = class Place {
  static hosts(dir) {
    const by = path.join(dir, 'by-arch')

    if (fs.existsSync(by) === false) return []

    return fs.readdirSync(by).filter((entry) => entry in HOSTS)
  }
  constructor(opts = {}) {
    this.to = opts.to || null
    this.scratch = opts.scratch || null
    this.push = opts.push || noop
    this.home = opts.home || os.homedir()
    this.mac = opts.mac === undefined ? isMac : opts.mac
    this.linux = opts.linux === undefined ? isLinux : opts.linux
    this.windows = opts.windows === undefined ? isWindows : opts.windows
    this.shells = opts.shells || SHELLS
  }

  folder(dir, host) {
    return this._place(dir, host, readJSON(path.join(dir, 'package.json')))
  }

  _place(dir, host, manifest) {
    const apps = path.join(dir, 'by-arch', host, 'app')

    if (fs.existsSync(apps) === false) {
      const built = fs.existsSync(path.join(dir, 'by-arch'))
        ? fs.readdirSync(path.join(dir, 'by-arch'))
        : []

      throw ERR_NOT_FOUND(
        `${dir} has nothing built for ${host}` +
          (built.length === 0 ? '' : `\nIt has: ${built.join(', ')}`),
        { host, dir, built }
      )
    }

    const name = manifest.productName ?? manifest.name
    const present = fs.readdirSync(apps).filter((entry) => entry.startsWith('.') === false)
    const targets = this._targets(name, manifest)
    const wanted = targets.filter((target) => target.bin || manifest.bin === undefined)
    const missing = wanted.filter((target) => present.includes(target.file) === false)

    if (missing.length > 0) {
      throw ERR_NOT_FOUND(
        `Not found for ${host}: ${missing.map((target) => target.file).join(', ')}` +
          (present.length === 0 ? '' : `\nThe deployment folder has: ${present.join(', ')}`),
        { host, dir, missing: missing.map((target) => target.file), present }
      )
    }

    const exists = []
    const installing = []

    for (const target of targets) {
      if (present.includes(target.file) === false) continue

      const occupied =
        target.ext === '.msix' && this.to === null
          ? this._msix(manifest.name)
          : fs.existsSync(target.dest)

      if (occupied) exists.push(target)
      else installing.push(target)
    }

    if (installing.length === 0) {
      throw ERR_DIR_NONEMPTY(
        `${isWindows ? 'Already installed:' : 'Refusing to overwrite existing:'}\n` +
          exists.map((target) => '  ' + target.dest).join('\n') +
          '\nRemove them and run it again to reinstall',
        { dests: exists.map((target) => target.dest) }
      )
    }

    const paths = new Set()

    for (const target of installing) {
      this.push('app', {
        app: target.name,
        name: manifest.name,
        version: manifest.version,
        upgrade: manifest.upgrade,
        dest: target.dest
      })

      this._install(path.join(apps, target.file), target, paths)
    }

    for (const dir of paths) this._path(dir)

    this.push('placed', {
      success: true,
      installed: installing.length,
      exists: exists.map((target) => target.dest)
    })

    return { installed: installing.length, exists: exists.map((target) => target.dest) }
  }

  _targets(name, manifest) {
    const home = this.home
    const targets = []

    if (manifest.bin) {
      const bins =
        typeof manifest.bin === 'string' ? { [manifest.name]: manifest.bin } : manifest.bin
      const ext = this.windows ? '.exe' : ''

      for (const bin of Object.keys(bins)) {
        targets.push({
          name: bin,
          file: bin + ext,
          ext,
          bin: true,
          dest: this.to
            ? path.join(this.to, bin + ext)
            : this.windows
              ? path.join(this._programs(home), name, bin + ext)
              : path.join(home, '.local', 'bin', bin)
        })
      }
    }

    const ext = this.mac ? '.app' : this.windows ? '.msix' : '.AppImage'

    targets.push({ name, file: name + ext, ext, bin: false, dest: this._app(name + ext, home) })

    return targets
  }

  _programs(home) {
    return path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Programs')
  }

  _app(file, home) {
    if (this.to) return path.join(this.to, file)
    if (this.windows) return null
    if (this.mac) return path.join(home, 'Applications', file)

    const dirs = [path.join(home, 'Applications'), path.join(home, 'AppImages')]
    const found = dirs.find((dir) => fs.existsSync(dir)) ?? path.join(home, '.local', 'bin')

    return path.join(found, file)
  }

  _msix(name) {
    const probe = capture('powershell', [
      '-NoProfile',
      '-Command',
      `$null -ne (Get-AppxPackage -Name '${name.replace(/'/g, "''")}' -ErrorAction SilentlyContinue)`
    ])

    return probe.stdout.trim() === 'True'
  }

  _install(from, target, paths) {
    const { dest, ext, bin } = target

    if (ext === '.msix' && this.to === null) {
      const MSIXManager = require('msix-manager')

      return new MSIXManager().addPackage(from)
    }

    fs.mkdirSync(path.dirname(dest), { recursive: true })

    try {
      move(from, dest)
    } catch (err) {
      if (err.code === 'EACCES' || err.code === 'EPERM') {
        throw ERR_OPERATION_FAILED(`Permission denied: ${dest}`, { dest })
      }
      throw err
    }

    if (ext === '.msix') {
      const cer = from.slice(0, -ext.length) + '.cer'
      if (fs.existsSync(cer)) move(cer, dest.slice(0, -ext.length) + '.cer')
      return
    }

    if (ext === '.exe') paths.add(path.dirname(dest))

    if (bin) {
      fs.chmodSync(dest, 0o755)
      if (this.windows === false) paths.add(path.join(this.home, '.local', 'bin'))
      return
    }

    if (this.linux) this._desktop(dest, target.name)
  }

  _desktop(dest, name) {
    fs.chmodSync(dest, 0o755)

    const extracted = path.join(this.scratch, 'squashfs-root')
    const file = this._extract(dest, extracted, name + '.desktop')
    const entry = fs
      .readFileSync(file, 'utf8')
      .replace(/^Exec=.*/m, `Exec=${dest}`)
      .replace(/^TryExec=.*/m, `TryExec=${dest}`)

    fs.writeFileSync(file, entry)

    capture(dest, ['--appimage-extract', 'usr/share/icons'], { cwd: this.scratch })

    const icons = path.join(extracted, 'usr', 'share', 'icons', 'hicolor')
    const home = this.home

    if (fs.existsSync(icons)) {
      fs.cpSync(icons, path.join(home, '.local', 'share', 'icons', 'hicolor'), {
        recursive: true,
        dereference: true,
        force: true
      })
    }

    const applications = path.join(home, '.local', 'share', 'applications')

    fs.mkdirSync(applications, { recursive: true })
    move(file, path.join(applications, name + '.desktop'))
  }

  _extract(appImage, extracted, file) {
    const probe = capture(appImage, ['--appimage-extract', file], { cwd: this.scratch })

    if (probe.status !== 0) {
      throw ERR_OPERATION_FAILED(`${appImage} could not extract ${file}`, { appImage, file })
    }

    const full = path.join(extracted, file)
    let stat = null

    try {
      stat = fs.lstatSync(full)
    } catch {
      stat = null // the name inside the image is not what was asked for, resolved below
    }

    if (stat !== null && stat.isSymbolicLink() === false) return full

    const target = path.resolve(path.dirname(full), fs.readlinkSync(full))

    if (fs.existsSync(target)) return target

    return this._extract(appImage, extracted, path.relative(extracted, target))
  }

  _path(dir) {
    if (process.env.PEAR_REPO_NO_PATH === '1') return

    if (this.windows) {
      const read = capture('powershell', [
        '-NoProfile',
        '-Command',
        "[Environment]::GetEnvironmentVariable('Path', 'User')"
      ])

      if (read.status !== 0) {
        throw ERR_OPERATION_FAILED(`Could not add ${dir} to PATH`, { dir })
      }

      const current = read.stdout.replace(/\r?\n$/, '')

      if (current.split(';').filter(Boolean).includes(dir)) return

      const next = (current ? current + ';' : '') + dir
      const write = capture('powershell', [
        '-NoProfile',
        '-Command',
        `[Environment]::SetEnvironmentVariable('Path', '${next.replace(/'/g, "''")}', 'User')`
      ])

      if (write.status !== 0) {
        throw ERR_OPERATION_FAILED(`Could not add ${dir} to PATH`, { dir })
      }

      this.push('path', { dir })
      return
    }

    const home = this.home
    const shell = process.env.SHELL ? path.basename(process.env.SHELL) : ''
    const candidates = this.shells[shell] ?? ['.profile']
    const existing = candidates.find((file) => fs.existsSync(path.join(home, file)))
    const file = path.join(home, existing ?? candidates[0])
    const line = shell === 'fish' ? `\nfish_add_path ${dir}` : `\nexport PATH="$PATH:${dir}"`
    const content = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''

    if ((process.env.PATH || '').split(':').includes(dir) || content.includes(line)) return

    fs.appendFileSync(file, line + '\n', 'utf8')
    this.push('path', { dir })
  }
}
