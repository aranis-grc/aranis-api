#!/usr/bin/env node
/**
 * The npm dependency gate of this repository's pipeline (Verify stage). One
 * file, identical in every repository of the OpenChain scope (SCRUM-1131); do
 * not edit it here, change the template and roll it out.
 *
 * Fails on any high or critical advisory in the RUNTIME tree (npm audit
 * --omit=dev), with or without a fixed version, unless ci/audit-exceptions.json
 * holds a valid, unexpired decision for it. Pass --include-dev to audit the
 * whole tree instead (the SaaS does).
 *
 * An exception is a registered decision (DOC-OSS-04 section 4), every field
 * required:
 *   advisory     GHSA / CVE id npm reports
 *   package      which package, through which path, and why the decision holds
 *   reason       accepted_risk | not_reachable | no_fix
 *   approved_by  the @aranis.ai address of who approved it
 *   expires      YYYY-MM-DD, at most 90 days ahead
 *   ticket       SCRUM-<n>
 * An invalid exception excuses nothing and fails the gate by itself, so a
 * decision cannot be half-written. An expired one stops counting, so a known
 * risk cannot sit there forgotten.
 *
 *   node ci/audit-gate.mjs                    # runs npm audit itself
 *   node ci/audit-gate.mjs --include-dev      # same, whole tree
 *   node ci/audit-gate.mjs --report r.json    # reads a saved `npm audit --json`
 *
 * Exits 0 when nothing unexcused is left, 1 otherwise.
 */

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const GATED = new Set(['high', 'critical'])
export const REASONS = new Set(['accepted_risk', 'not_reachable', 'no_fix'])
export const MAX_EXCEPTION_DAYS = 90
const FIELDS = ['advisory', 'package', 'reason', 'approved_by', 'expires', 'ticket']

export function advisoriesFrom(report) {
  // npm audit prints {"error": ...} and exits non-zero when it cannot audit (no
  // lockfile, registry or network failure). That is not a clean report: a gate
  // that cannot look fails.
  if (report?.error || typeof report?.vulnerabilities !== 'object' || report.vulnerabilities === null || !report.metadata) {
    const why = report?.error ? `${report.error.code ?? 'error'}: ${report.error.summary ?? JSON.stringify(report.error)}` : 'no vulnerabilities/metadata in the report'
    throw new Error(`npm audit did not produce an audit report (${why})`)
  }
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

function addDays(isoDate, days) {
  const d = new Date(`${isoDate}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/**
 * Splits the exceptions file into the valid entries and the problems found.
 * `today` is YYYY-MM-DD. An entry with any problem is left out of `valid`.
 */
export function validateExceptions(exceptions, today) {
  const valid = []
  const problems = []
  if (!Array.isArray(exceptions)) return { valid, problems: ['the exceptions file is not a JSON array'] }
  const limit = addDays(today, MAX_EXCEPTION_DAYS)
  for (const e of exceptions) {
    const name = String(e?.advisory ?? '?')
    const missing = FIELDS.filter((f) => typeof e?.[f] !== 'string' || !e[f].trim())
    const wrong = []
    if (!missing.includes('reason') && !REASONS.has(e.reason)) wrong.push(`reason "${e.reason}" is not one of ${[...REASONS].join(', ')}`)
    if (!missing.includes('approved_by') && !/^[^@\s]+@aranis\.ai$/.test(e.approved_by)) wrong.push(`approved_by "${e.approved_by}" is not an @aranis.ai address`)
    if (!missing.includes('ticket') && !/^SCRUM-\d+$/.test(e.ticket)) wrong.push(`ticket "${e.ticket}" is not SCRUM-<n>`)
    if (!missing.includes('expires')) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(e.expires) || Number.isNaN(Date.parse(e.expires))) wrong.push(`expires "${e.expires}" is not YYYY-MM-DD`)
      else if (e.expires > limit) wrong.push(`expires ${e.expires} is more than ${MAX_EXCEPTION_DAYS} days ahead`)
    }
    if (missing.length) wrong.unshift(`missing ${missing.join(', ')}`)
    if (wrong.length) problems.push(`invalid exception ${name}: ${wrong.join('; ')}`)
    else valid.push(e)
  }
  return { valid, problems }
}

export function judge(advisories, exceptions, today) {
  const byId = new Map(exceptions.map((e) => [e.advisory, e]))
  const blocking = []
  const excused = []
  for (const a of advisories) {
    const e = byId.get(a.id)
    if (!e) blocking.push({ ...a, why: 'no valid entry in ci/audit-exceptions.json' })
    else if (e.expires < today) blocking.push({ ...a, why: `exception expired on ${e.expires} (${e.ticket})` })
    else excused.push({ ...a, exception: e })
  }
  const seen = new Set(advisories.map((a) => a.id))
  const stale = exceptions.filter((e) => !seen.has(e.advisory))
  return { blocking, excused, stale }
}

function main() {
  const at = process.argv.indexOf('--report')
  const npmArgs = process.argv.includes('--include-dev') ? ['audit', '--json'] : ['audit', '--omit=dev', '--json']
  const raw = at > 0
    ? readFileSync(process.argv[at + 1], 'utf8')
    : (() => {
        try {
          return execFileSync('npm', npmArgs, { encoding: 'utf8', maxBuffer: 64 << 20 })
        } catch (err) {
          // npm audit exits non-zero whenever it finds anything; the JSON is still there.
          if (err.stdout) return err.stdout
          throw err
        }
      })()
  const today = new Date().toISOString().slice(0, 10)
  const file = JSON.parse(readFileSync(new URL('./audit-exceptions.json', import.meta.url), 'utf8'))
  const { valid, problems } = validateExceptions(file, today)
  let advisories
  try {
    advisories = advisoriesFrom(JSON.parse(raw))
  } catch (err) {
    console.log(`BLOCKING: ${err.message}`)
    process.exit(1)
  }
  const { blocking, excused, stale } = judge(advisories, valid, today)

  for (const a of excused) {
    const e = a.exception
    console.log(`excused until ${e.expires}: ${a.id} (${a.severity}) in ${[...a.packages].join(', ')} - ${e.reason}, approved by ${e.approved_by}, ${e.ticket}`)
  }
  for (const e of stale) console.log(`exception no longer needed, remove it: ${e.advisory} (${e.package})`)
  for (const p of problems) console.log(`BLOCKING: ${p}`)
  for (const a of blocking) {
    console.log(`BLOCKING: ${a.id} (${a.severity}) in ${[...a.packages].join(', ')}: ${a.title} - ${a.why}`)
  }
  if (blocking.length || problems.length) {
    console.log(`${blocking.length} high or critical advisory(ies) without a valid exception, ${problems.length} invalid exception(s).`)
    process.exit(1)
  }
  console.log(`No high or critical advisory without a valid exception (${excused.length} excused).`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
