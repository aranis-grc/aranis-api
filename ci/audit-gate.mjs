#!/usr/bin/env node
/**
 * The dependency gate of aranis-api-pipeline (SCRUM-1056), copied from
 * account-aranis ci/audit-gate.mjs. Fails on any high or critical advisory in
 * the RUNTIME tree (--omit=dev), except the ones ci/audit-exceptions.json names.
 * An exception stops counting on its `expires` date, so a known risk cannot sit
 * there forgotten.
 *
 *   node ci/audit-gate.mjs                    # runs npm audit itself
 *   node ci/audit-gate.mjs --report r.json    # reads a saved `npm audit --json`
 *
 * Exits 0 when nothing unexcused is left, 1 otherwise.
 *
 * In this repository the script runs from sdk/typescript (see ci/verify.sh):
 * the SDK is the one package that ships, and npm audit reads the lockfile of
 * the directory it runs in. Exceptions still live in ci/audit-exceptions.json.
 */

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const GATED = new Set(['high', 'critical'])

export function advisoriesFrom(report) {
  const found = new Map()
  for (const [pkg, vuln] of Object.entries(report.vulnerabilities ?? {})) {
    for (const via of vuln.via ?? []) {
      if (typeof via !== 'object' || !GATED.has(via.severity)) continue
      const id = String(via.url ?? '').split('/').pop() || String(via.source)
      if (!found.has(id)) found.set(id, { id, severity: via.severity, packages: new Set(), title: via.title })
      found.get(id).packages.add(pkg)
    }
  }
  return [...found.values()]
}

export function judge(advisories, exceptions, today) {
  const byId = new Map(exceptions.map((e) => [e.advisory, e]))
  const blocking = []
  const excused = []
  for (const a of advisories) {
    const e = byId.get(a.id)
    if (!e) blocking.push({ ...a, why: 'not in ci/audit-exceptions.json' })
    else if (e.expires < today) blocking.push({ ...a, why: `exception expired on ${e.expires} (${e.ticket})` })
    else excused.push({ ...a, exception: e })
  }
  const seen = new Set(advisories.map((a) => a.id))
  const stale = exceptions.filter((e) => !seen.has(e.advisory))
  return { blocking, excused, stale }
}

function main() {
  const at = process.argv.indexOf('--report')
  const raw = at > 0
    ? readFileSync(process.argv[at + 1], 'utf8')
    : (() => {
        try {
          return execFileSync('npm', ['audit', '--omit=dev', '--json'], { encoding: 'utf8', maxBuffer: 64 << 20 })
        } catch (err) {
          // npm audit exits non-zero whenever it finds anything; the JSON is still there.
          if (err.stdout) return err.stdout
          throw err
        }
      })()
  const exceptions = JSON.parse(readFileSync(new URL('./audit-exceptions.json', import.meta.url), 'utf8'))
  const today = new Date().toISOString().slice(0, 10)
  const { blocking, excused, stale } = judge(advisoriesFrom(JSON.parse(raw)), exceptions, today)

  for (const a of excused) {
    console.log(`excused until ${a.exception.expires}: ${a.id} (${a.severity}) in ${[...a.packages].join(', ')} - ${a.exception.ticket}`)
  }
  for (const e of stale) console.log(`exception no longer needed, remove it: ${e.advisory} (${e.package})`)
  for (const a of blocking) {
    console.log(`BLOCKING: ${a.id} (${a.severity}) in ${[...a.packages].join(', ')}: ${a.title} - ${a.why}`)
  }
  if (blocking.length) {
    console.log(`${blocking.length} high or critical advisory(ies) without a valid exception.`)
    process.exit(1)
  }
  console.log(`No high or critical advisory without a valid exception (${excused.length} excused).`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
