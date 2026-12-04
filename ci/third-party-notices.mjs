#!/usr/bin/env node
/**
 * Third-party notices generator (SCRUM-1059, OpenChain / ISO/IEC 5230).
 *
 * Writes the notices file for the open source packages this app ships: for
 * each package in the PRODUCTION dependency tree, its name, version, declared
 * license and the full text of every LICENSE / LICENCE / NOTICE / COPYING file
 * the package carries. A package that carries none gets the line
 * "license file not provided by the package".
 *
 *   node ci/third-party-notices.mjs                                   # -> public/third-party-notices.txt
 *   node ci/third-party-notices.mjs --out THIRD-PARTY-NOTICES.md      # Markdown (by extension)
 *   node ci/third-party-notices.mjs --root path/to/app --out notices.txt
 *
 * The production tree comes from the lockfile (package-lock.json or
 * npm-shrinkwrap.json, lockfileVersion >= 2): every entry under node_modules/
 * that npm did not flag `dev`. That is the same set `npm ls --omit=dev --all`
 * prints, without depending on `npm ls`, which exits non-zero on harmless
 * peer-range warnings. Texts are read from the INSTALLED package
 * (node_modules/<pkg>), so `npm ci` must have run first.
 *
 * The company's own packages (@aranis-grc/*, @paulojoy/*) are not third
 * party and are left out.
 *
 * The output is deterministic: packages sorted by name then version, files by
 * name, line endings normalized, no timestamp. The same commit and the same
 * platform always produce the same bytes.
 *
 * No npm dependency on purpose: this file is copied, identical, into every
 * Aranis app (like ci/audit-gate.mjs), and it runs before `next build` in the
 * image build. Any failure exits non-zero, so the build fails with it.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const OWN_SCOPES = ['@aranis-grc/', '@paulojoy/']
export const NO_LICENSE_FILE = 'license file not provided by the package'
export const DEFAULT_OUT = 'public/third-party-notices.txt'

// LICENSE, LICENCE, NOTICE, COPYING and UNLICENSE, with or without a suffix:
// LICENSE.md, license.txt, LICENSE-MIT, COPYING.LESSER, NOTICE.txt ...
const LICENSE_FILE = /^(?:un)?(?:licen[cs]e|notice|copying)(?:[-._].*)?$/i
// Source files that happen to match the pattern above are not license texts.
const NOT_A_TEXT = /\.(?:[cm]?js|ts|json|map)$/i

class NoticesError extends Error {}

/**
 * @typedef {{ name: string, text: string }} LicenseFile
 * @typedef {{ name: string, version: string, license: string, files: LicenseFile[] }} NoticePackage
 */

/** Reads the lockfile of `root` and returns its `packages` map. */
export function readLockfile(root) {
  for (const name of ['npm-shrinkwrap.json', 'package-lock.json']) {
    const file = join(root, name)
    if (!existsSync(file)) continue
    const lock = JSON.parse(readFileSync(file, 'utf8'))
    if (!lock.packages || (lock.lockfileVersion ?? 1) < 2) {
      throw new NoticesError(`${name} is lockfileVersion ${lock.lockfileVersion ?? 1}; version 2 or later is required (npm 7+)`)
    }
    return lock.packages
  }
  throw new NoticesError(`no package-lock.json or npm-shrinkwrap.json in ${root}`)
}

/** Normalizes the license fields of a package.json into one expression. */
export function declaredLicense(pkg) {
  const one = l => (typeof l === 'string' ? l : l && typeof l.type === 'string' ? l.type : null)
  const direct = one(pkg.license)
  if (direct) return direct.trim()
  if (Array.isArray(pkg.licenses)) {
    const all = pkg.licenses.map(one).filter(Boolean)
    if (all.length === 1) return all[0].trim()
    if (all.length > 1) return `(${all.map(s => s.trim()).join(' OR ')})`
  }
  return 'UNKNOWN'
}

function normalizeText(text) {
  return text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trimEnd()
}

/**
 * License, notice and copying files at the root of an installed package.
 * @param {string} dir
 * @returns {LicenseFile[]}
 */
export function licenseFiles(dir) {
  return readdirSync(dir)
    .filter(name => LICENSE_FILE.test(name) && !NOT_A_TEXT.test(name))
    .filter(name => statSync(join(dir, name)).isFile())
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map(name => ({ name, text: normalizeText(readFileSync(join(dir, name), 'utf8')) }))
}

function nameFromPath(lockPath) {
  return lockPath.slice(lockPath.lastIndexOf('node_modules/') + 'node_modules/'.length)
}

/**
 * The production packages of the app at `root`, one entry per name@version,
 * sorted. Throws when a non-optional production package is not installed.
 * @param {string} root
 * @returns {NoticePackage[]}
 */
export function collectPackages(root) {
  const packages = readLockfile(root)
  const seen = new Map()
  for (const [lockPath, entry] of Object.entries(packages)) {
    if (!lockPath.includes('node_modules/')) continue // the root and workspaces
    if (entry.dev || entry.link || entry.extraneous) continue
    const name = entry.name ?? nameFromPath(lockPath)
    if (OWN_SCOPES.some(scope => name.startsWith(scope))) continue

    const dir = join(root, lockPath)
    const manifest = join(dir, 'package.json')
    if (!existsSync(manifest)) {
      // An optional dependency for another platform (@next/swc-darwin-arm64,
      // @img/sharp-win32-x64 ...) is in the lockfile and never installed here.
      if (entry.optional || entry.devOptional) continue
      throw new NoticesError(`${lockPath} is a production dependency and is not installed; run npm ci first`)
    }
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
    const version = pkg.version ?? entry.version ?? '0.0.0'
    const key = `${name}@${version}`
    if (seen.has(key)) continue
    seen.set(key, { name, version, license: declaredLicense(pkg), files: licenseFiles(dir) })
  }
  return [...seen.values()].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : a.version > b.version ? 1 : 0,
  )
}

function intro(app, count) {
  return [
    `This software (${app}) includes the open source packages listed below.`,
    'Each entry gives the package name and version, the license the package',
    'declares in its package.json, and the full text of the license, notice and',
    'copying files the package ships. Generated at build time from the lockfile',
    '(production dependencies only) by ci/third-party-notices.mjs.',
    '',
    `Packages: ${count}`,
  ]
}

/** Renders the notices as plain text. */
export function renderText(app, list) {
  const rule = '='.repeat(80)
  const out = [`THIRD-PARTY SOFTWARE NOTICES - ${app}`, '', ...intro(app, list.length)]
  for (const p of list) {
    out.push('', rule, `${p.name}@${p.version}`, `License: ${p.license}`, rule)
    if (p.files.length === 0) out.push('', NO_LICENSE_FILE)
    for (const f of p.files) out.push('', `--- ${f.name}`, '', f.text)
  }
  return out.join('\n') + '\n'
}

/** Renders the notices as Markdown (THIRD-PARTY-NOTICES.md of a source package). */
export function renderMarkdown(app, list) {
  const out = [`# Third-party software notices - ${app}`, '', ...intro(app, list.length)]
  for (const p of list) {
    out.push('', `## ${p.name}@${p.version}`, '', `License: \`${p.license}\``)
    if (p.files.length === 0) out.push('', NO_LICENSE_FILE)
    for (const f of p.files) {
      // A fence longer than any backtick run in the text, so no license can close it.
      const longest = Math.max(0, ...(f.text.match(/`+/g) ?? []).map(s => s.length))
      const fence = '`'.repeat(Math.max(3, longest + 1))
      out.push('', `### ${f.name}`, '', `${fence}text`, f.text, fence)
    }
  }
  return out.join('\n') + '\n'
}

/** Generates the notices for the app at `root` and writes them to `out`. */
export function generate({ root = process.cwd(), out = DEFAULT_OUT } = {}) {
  const appRoot = resolve(root)
  const appPkg = JSON.parse(readFileSync(join(appRoot, 'package.json'), 'utf8'))
  const app = `${appPkg.name ?? 'app'}@${appPkg.version ?? '0.0.0'}`
  const list = collectPackages(appRoot)
  const target = resolve(appRoot, out)
  const body = /\.md$/i.test(target) ? renderMarkdown(app, list) : renderText(app, list)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, body, 'utf8')
  return { target, count: list.length, bytes: Buffer.byteLength(body, 'utf8') }
}

function parseArgs(argv) {
  const opts = {}
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (flag !== '--root' && flag !== '--out') throw new NoticesError(`unknown argument: ${flag}`)
    const value = argv[++i]
    if (!value) throw new NoticesError(`${flag} needs a value`)
    opts[flag.slice(2)] = value
  }
  return opts
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { target, count, bytes } = generate(parseArgs(process.argv.slice(2)))
    console.log(`third-party notices: ${count} packages, ${bytes} bytes -> ${target}`)
  } catch (err) {
    console.error(`third-party notices FAILED: ${err instanceof Error ? err.message : err}`)
    process.exit(1)
  }
}
