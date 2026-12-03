const fs = require('fs')
const path = require('path')
const build = require('bare-build')

const { name, version } = require('./package.json')

const host = process.platform + '-' + process.arch
const out = path.join(__dirname, 'out', 'make', host)
const staging = path.join(__dirname, 'out', 'build', host)

async function main() {
  fs.rmSync(staging, { recursive: true, force: true })
  fs.mkdirSync(out, { recursive: true })

  for await (const resource of build(path.join(__dirname, 'cli.js'), {
    base: __dirname,
    hosts: [host],
    identifier: `to.pear.repo.test.${name}`,
    version,
    format: 'executable',
    out: staging
  })) {
    if (resource.type === 'file') continue

    const dest = path.join(out, path.basename(resource.path))

    fs.rmSync(dest, { recursive: true, force: true })
    fs.renameSync(resource.path, dest)

    process.stdout.write(`built ${resource.type} ${path.basename(dest)} for ${host}\n`)
  }

  fs.rmSync(staging, { recursive: true, force: true })
}

main().catch((err) => {
  process.stderr.write(err.stack + '\n')
  process.exit(1)
})
