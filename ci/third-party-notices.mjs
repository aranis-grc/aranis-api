#!/usr/bin/env node
/**
 * Third-party notices generator (SCRUM-1059). One script, copied unchanged into
 * every repository, like ci/audit-gate.mjs. No npm dependency.
 *
 * It reads the PRODUCTION tree of a package from its package-lock.json (every
 * entry under `packages` that is not `dev`), then, for each package, its
 * node_modules/<pkg>/package.json and the LICENSE / NOTICE / COPYING files it
 * ships. Output is deterministic: packages sorted by name then version, files
 * sorted by name, no dates.
 *
 *   node ci/third-party-notices.mjs                          # txt to stdout, cwd
 *   node ci/third-party-notices.mjs --out public/third-party-notices.txt
 *   node ci/third-party-notices.mjs --dir sdk/typescript --out THIRD-PARTY-NOTICES.md
 *
 * --dir     the package whose runtime tree is listed (default: cwd). It must
 *           hold package-lock.json and an installed node_modules (npm ci).
 * --out     the file to write (default: stdout).
 * --format  txt or md (default: md when --out ends in .md, txt otherwise).
 *
 * Own packages (@aranis-grc/*, @aranis-ai/*, @paulojoy/*) are left out. A
 * package without any license file gets the line "license file not provided by
 * the package". An optional package that is not installed (a platform binary
 * for another OS or CPU) is not shipped by this build and is left out, so run
 * the script on the platform that builds what is distributed. Any other failure (no lockfile, a non-optional package missing
 * from node_modules) exits 1, so the build that runs it fails.
 */

import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const OWN_SCOPES = ['@aranis-grc/', '@aranis-ai/', '@paulojoy/']
const LICENSE_FILE = /^(licen[cs]e|notice|copying)([.\-_].*)?$/i
const NO_LICENSE_FILE = 'license file not provided by the package'

/** Name of a lockfile entry from its path: the part after the last node_modules/. */
function nameFromPath(path) {
  const i = path.lastIndexOf('node_modules/')
  return i === -1 ? path : path.slice(i + 'node_modules/'.length)
}

/** SPDX expression from package.json, including the legacy object and array forms. */
export function spdxOf(manifest) {
  const l = manifest?.license ?? manifest?.licenses
  if (typeof l === 'string') return l
  if (Array.isArray(l)) {
    const types = l.map((x) => (typeof x === 'string' ? x : x?.type)).filter(Boolean)
    return types.length > 1 ? `(${types.join(' OR ')})` : types[0] ?? 'UNKNOWN'
  }
  if (l && typeof l === 'object' && l.type) return l.type
  return 'UNKNOWN'
}

/** The production packages of a lockfile (v2/v3), deduplicated by name@version. */
export function runtimePackages(lock) {
  if (!lock.packages) throw new Error('package-lock.json has no "packages" map (lockfileVersion 2 or later is required)')
  const found = new Map()
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path === '' || entry.dev || entry.link) continue
    if (!path.includes('node_modules/')) continue // workspace sources, not installed packages
    const name = entry.name ?? nameFromPath(path)
    if (OWN_SCOPES.some((s) => name.startsWith(s))) continue
    const key = `${name}@${entry.version}`
    if (!found.has(key)) found.set(key, { name, version: entry.version, path, optional: Boolean(entry.optional) })
  }
  return [...found.values()].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : a.version > b.version ? 1 : 0,
  )
}

/** Reads manifest and license files of each package from node_modules. */
export function collect(dir, packages) {
  return packages.map((p) => {
    const pkgDir = join(dir, p.path)
    if (!existsSync(join(pkgDir, 'package.json'))) {
      // An optional package absent from node_modules (a platform binary for
      // another OS/CPU) is not part of what this build ships.
      if (p.optional) return null
      throw new Error(`${p.name}@${p.version} is in the lockfile but not in ${p.path}: run npm ci first`)
    }
    const manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
    const files = readdirSync(pkgDir)
      .filter((f) => LICENSE_FILE.test(f) && statSync(join(pkgDir, f)).isFile())
      .sort()
      .map((f) => ({ name: f, text: readFileSync(join(pkgDir, f), 'utf8').replace(/\r\n?/g, '\n').trimEnd() }))
    return { ...p, license: spdxOf(manifest), files, note: files.length ? null : NO_LICENSE_FILE }
  }).filter(Boolean)
}

function fenceFor(text) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length))
  return '`'.repeat(Math.max(3, longest + 1))
}

export function render(subject, items, format) {
  const out = []
  if (format === 'md') {
    out.push('# Avisos de terceiros', '')
    out.push(`Componentes de terceiros distribuídos com ${subject}: a árvore de produção (dependências de runtime), lida do package-lock.json. Para cada pacote: nome, versão, licença (SPDX) e o texto integral dos arquivos de licença que o pacote traz.`, '')
    out.push('Arquivo gerado por `ci/third-party-notices.mjs`. Não edite à mão.', '')
    if (!items.length) {
      out.push('Nenhuma dependência de runtime: nada de terceiros é distribuído com este pacote.')
      return out.join('\n') + '\n'
    }
    out.push(`Total: ${items.length} pacote(s).`, '')
    for (const it of items) {
      out.push(`## ${it.name} ${it.version}`, '', `Licença: \`${it.license}\``, '')
      if (it.note) out.push(it.note, '')
      for (const f of it.files) {
        const fence = fenceFor(f.text)
        out.push(`### ${f.name}`, '', `${fence}text`, f.text, fence, '')
      }
    }
    return out.join('\n').trimEnd() + '\n'
  }
  const rule = '='.repeat(78)
  out.push('AVISOS DE TERCEIROS / THIRD-PARTY NOTICES', '')
  out.push(`Componentes de terceiros distribuídos com ${subject} (árvore de produção, lida do package-lock.json).`)
  out.push('Gerado por ci/third-party-notices.mjs.', '')
  if (!items.length) {
    out.push('Nenhuma dependência de runtime: nada de terceiros é distribuído.')
    return out.join('\n') + '\n'
  }
  out.push(`Total: ${items.length} pacote(s).`, '')
  for (const it of items) {
    out.push(rule, `${it.name} ${it.version}`, `License: ${it.license}`, rule, '')
    if (it.note) out.push(it.note, '')
    for (const f of it.files) out.push(`--- ${f.name}`, '', f.text, '')
  }
  return out.join('\n').trimEnd() + '\n'
}

function parseArgs(argv) {
  const args = { dir: '.', out: null, format: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--dir' || a === '--out' || a === '--format') {
      const v = argv[++i]
      if (!v) throw new Error(`${a} needs a value`)
      args[a.slice(2)] = v
    } else {
      throw new Error(`unknown argument: ${a}`)
    }
  }
  args.format ??= args.out?.endsWith('.md') ? 'md' : 'txt'
  if (!['md', 'txt'].includes(args.format)) throw new Error(`--format must be md or txt, got ${args.format}`)
  return args
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const dir = resolve(args.dir)
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8'))
  const items = collect(dir, runtimePackages(lock))
  const text = render(manifest.name ?? 'este pacote', items, args.format)
  if (args.out) {
    writeFileSync(args.out, text)
    console.error(`third-party notices: ${items.length} package(s) -> ${args.out}`)
  } else {
    process.stdout.write(text)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main()
  } catch (err) {
    console.error(`third-party notices FAILED: ${err.message}`)
    process.exit(1)
  }
}
