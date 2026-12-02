const PearError = require('pear-errors')
const { GIP_LINK } = require('./constants.js')

class RepoError extends PearError {
  static ERR_DECLINED = ERR_DECLINED
  static ERR_UNSATISFIED = ERR_UNSATISFIED
  static ERR_STEP_MISSING = ERR_STEP_MISSING
  static ERR_STEP_REENTERED = ERR_STEP_REENTERED
  static known = known

  static describe = describe
  static remedy = remedy
  static advice = advice
  static gipMissing = gipMissing
  static npmrc = npmrc
  static npmrcMissing = npmrcMissing
}

function known(prefix = 'ERR_') {
  return [
    ...Object.getOwnPropertyNames(RepoError).filter((name) => name.startsWith(prefix)),
    ...PearError.known(prefix)
  ]
}

function ERR_DECLINED(msg, info = null) {
  return new RepoError(msg, ERR_DECLINED, info)
}

function ERR_UNSATISFIED(msg, info = null) {
  return new RepoError(msg, ERR_UNSATISFIED, info)
}

function ERR_STEP_MISSING(msg, info = null) {
  return new RepoError(msg, ERR_STEP_MISSING, info)
}

function ERR_STEP_REENTERED(msg, info = null) {
  return new RepoError(msg, ERR_STEP_REENTERED, info)
}

function describe(entry) {
  if (entry.scheme === 'host') return 'the machine'
  if (entry.scheme === 'npm') return `the npm registry (${entry.tool})`
  return entry.address
}

function remedy(entry, version, self = null) {
  if (entry.scheme === 'drive') return `pear install ${entry.address}`
  if (entry.scheme === 'repo') {
    return self === null ? `install ${entry.address}` : `${self} install ${entry.address}`
  }
  if (entry.scheme === 'npm') return `npm i -g ${entry.tool}@${version || entry.range}`
  return null
}

function advice(entry, offers, fits, self = null) {
  if (offers === null || fits !== true) return ''
  const fix = remedy(entry, offers, self)
  return fix === null ? '' : `\nInstall ${offers} with: ${fix}`
}

function gipMissing(name, why) {
  return `${name} is not on PATH — ${why}\nInstall the gip CLI: pear install ${GIP_LINK}`
}

function npmrc(file, key, want, found) {
  return found === undefined
    ? `${file} needs "${key}=${want}"`
    : `${file} needs "${key}=${want}", not "${key}=${found}"`
}

function npmrcMissing(file, key, want) {
  return `${file} does not exist — npm needs "${key}=${want}" in it to install a pear dependency`
}

module.exports = RepoError
