const os = require('os')
const path = require('path')
const { isMac, isLinux } = require('which-runtime')

const PEAR_DIR = isMac
  ? path.join(os.homedir(), 'Library', 'Application Support', 'pear')
  : isLinux
    ? path.join(os.homedir(), '.config', 'pear')
    : path.join(os.homedir(), 'AppData', 'Roaming', 'pear')

const GIP_NPM_GIT = 'git+pear'

module.exports = {
  PEAR_DIR,
  GC: path.join(PEAR_DIR, 'gc'),

  LABEL: 'toolchain',

  GIT: 'git+',
  PEAR: 'pear://',
  PROTOCOL: 'pear:',
  SEMVER: /^semver[:=]/,
  NPM_PEAR: /^(?:git\+)?file:\/\/pear\//,

  GIP_HELPER: 'git-remote-git+pear',
  GIP_NPM_GIT,
  GIP_LINK: 'pear://gipjk71nbuj3zasm4ywczb93zqk5xbfup16c6d5j8w8yeja4ob6o',
  NPMRC: { git: GIP_NPM_GIT, 'allow-git': 'all' },

  TAIL: 8192,
  PROBE: 15000,
  REMOTE: 60000,
  DRIVE: 30000,

  HOST_TOOLS: new Set(['npm', 'pear', 'node', 'git']),

  HOSTS: {
    'darwin-arm64': { option: 'darwinArm64App' },
    'darwin-x64': { option: 'darwinX64App' },
    'linux-arm64': { option: 'linuxArm64App' },
    'linux-x64': { option: 'linuxX64App' },
    'win32-arm64': { option: 'win32Arm64App' },
    'win32-x64': { option: 'win32X64App' },
    'android-arm': { option: 'androidArm' },
    'android-arm64': { option: 'androidArm64' },
    'android-ia32': { option: 'androidIa32' },
    'android-x64': { option: 'androidX64' },
    'ios-arm64': { option: 'iosArm64' },
    'ios-arm64-simulator': { option: 'iosArm64Simulator' },
    'ios-x64-simulator': { option: 'iosX64Simulator' }
  }
}
