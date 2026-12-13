const { version } = require('../package.json')

const expected = `v${version}`
const actual = process.env.RELEASE_TAG ?? process.argv[2]
if (actual !== expected) {
  console.error(`Release tag must be ${expected}; received ${JSON.stringify(actual)}.`)
  process.exitCode = 1
}
