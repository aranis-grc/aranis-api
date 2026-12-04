// Unit test of ci/third-party-notices.mjs (SCRUM-1059), on node:test so the
// generator stays free of npm dependencies. Run: node --test ci/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectPackages, generate, NO_LICENSE_FILE } from './third-party-notices.mjs'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'notices-'))
  const pkg = (path, manifest, files = {}) => {
    mkdirSync(join(root, path), { recursive: true })
    writeFileSync(join(root, path, 'package.json'), JSON.stringify(manifest))
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, path, name), text)
  }
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'demo-app', version: '1.2.3' }))
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': { name: 'demo-app' },
      'node_modules/zeta': { version: '2.0.0' },
      'node_modules/alpha': { version: '1.0.0' },
      'node_modules/alpha/node_modules/zeta': { version: '1.0.0' },
      'node_modules/dup/node_modules/alpha': { version: '1.0.0' },
      'node_modules/dup': { version: '0.1.0' },
      'node_modules/devonly': { version: '9.9.9', dev: true },
      'node_modules/@aranis-grc/billing-ui': { version: '1.0.0' },
      'node_modules/@paulojoy/filament': { version: '0.17.0' },
      'node_modules/@next/swc-darwin-arm64': { version: '16.0.0', optional: true },
    },
  }))
  pkg('node_modules/zeta', { name: 'zeta', version: '2.0.0', license: 'MIT' }, { 'LICENSE': 'MIT text\r\n', 'index.js': '' })
  pkg('node_modules/alpha', { name: 'alpha', version: '1.0.0', licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] },
    { 'NOTICE': 'alpha notice', 'LICENSE-MIT': 'alpha mit', 'license.js': 'not a text' })
  pkg('node_modules/alpha/node_modules/zeta', { name: 'zeta', version: '1.0.0', license: { type: 'ISC' } }, { 'licence.md': 'isc' })
  pkg('node_modules/dup/node_modules/alpha', { name: 'alpha', version: '1.0.0', license: 'MIT' })
  pkg('node_modules/dup', { name: 'dup', version: '0.1.0' })
  pkg('node_modules/devonly', { name: 'devonly', version: '9.9.9', license: 'MIT' }, { LICENSE: 'dev' })
  pkg('node_modules/@aranis-grc/billing-ui', { name: '@aranis-grc/billing-ui', version: '1.0.0' })
  pkg('node_modules/@paulojoy/filament', { name: '@paulojoy/filament', version: '0.17.0' })
  return root
}

test('collects the production tree, sorted, without dev, own scopes or absent optionals', () => {
  const root = fixture()
  try {
    const list = collectPackages(root)
    assert.deepEqual(list.map(p => `${p.name}@${p.version}`), ['alpha@1.0.0', 'dup@0.1.0', 'zeta@1.0.0', 'zeta@2.0.0'])
    const alpha = list[0]
    assert.equal(alpha.license, '(MIT OR Apache-2.0)')
    assert.deepEqual(alpha.files.map(f => f.name), ['LICENSE-MIT', 'NOTICE'])
    assert.equal(list[1].license, 'UNKNOWN')
    assert.equal(list[2].license, 'ISC')
    assert.equal(list[3].files[0].text, 'MIT text')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('writes deterministic text and markdown, flagging packages without a license file', () => {
  const root = fixture()
  try {
    generate({ root, out: 'public/third-party-notices.txt' })
    const first = readFileSync(join(root, 'public/third-party-notices.txt'), 'utf8')
    generate({ root, out: 'public/third-party-notices.txt' })
    assert.equal(readFileSync(join(root, 'public/third-party-notices.txt'), 'utf8'), first)
    assert.match(first, /demo-app@1\.2\.3/)
    assert.match(first, /dup@0\.1\.0\nLicense: UNKNOWN\n=+\n\nlicense file not provided by the package/)
    assert.ok(first.includes(NO_LICENSE_FILE))
    assert.ok(!first.includes('devonly') && !first.includes('@paulojoy') && !first.includes('@aranis-grc'))
    assert.ok(first.indexOf('alpha@1.0.0') < first.indexOf('zeta@1.0.0'))

    generate({ root, out: 'THIRD-PARTY-NOTICES.md' })
    const md = readFileSync(join(root, 'THIRD-PARTY-NOTICES.md'), 'utf8')
    assert.match(md, /^# Third-party software notices - demo-app@1\.2\.3/)
    assert.match(md, /## zeta@2\.0\.0\n\nLicense: `MIT`\n\n### LICENSE\n\n```text\nMIT text\n```/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('fails when a production package is not installed', () => {
  const root = fixture()
  try {
    rmSync(join(root, 'node_modules/zeta'), { recursive: true })
    assert.throws(() => collectPackages(root), /node_modules\/zeta is a production dependency and is not installed/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
