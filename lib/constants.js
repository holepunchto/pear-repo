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
    'darwin-arm64': { os: 'darwin', option: 'darwinArm64App', ext: '', packaged: '.app' },
    'darwin-x64': { os: 'darwin', option: 'darwinX64App', ext: '', packaged: '.app' },
    'linux-arm64': { os: 'linux', option: 'linuxArm64App', ext: '', packaged: '.AppImage' },
    'linux-x64': { os: 'linux', option: 'linuxX64App', ext: '', packaged: '.AppImage' },
    'win32-arm64': { os: 'win32', option: 'win32Arm64App', ext: '.exe', packaged: '.msix' },
    'win32-x64': { os: 'win32', option: 'win32X64App', ext: '.exe', packaged: '.msix' },
    'android-arm64': { os: 'android', option: 'androidArm64', ext: '', packaged: '.apk' },
    'ios-arm64': { os: 'ios', option: 'iosArm64', ext: '', packaged: '.ipa' },
    'ios-arm64-simulator': { os: 'ios', option: 'iosArm64Simulator', ext: '', packaged: '.ipa' },
    'ios-x64-simulator': { os: 'ios', option: 'iosX64Simulator', ext: '', packaged: '.ipa' }
  }
}
