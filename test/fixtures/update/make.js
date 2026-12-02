// The make step of a project pear-repo clones and builds: one executable per
// host, named after the package, which prints the version it was built from.
const fs = require('fs')
const path = require('path')

const { version } = require('./package.json')

const host = process.platform + '-' + process.arch
const dir = path.join(__dirname, 'out', 'make', host)

fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(path.join(dir, 'update'), `#!/bin/sh\necho "update ${version}"\n`, { mode: 0o755 })

process.stdout.write(`built update ${version} for ${host}\n`)
