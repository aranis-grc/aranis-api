// Unit test of ci/audit-gate.mjs (SCRUM-1131): node --test ci/audit-gate.test.mjs
// A gate that only ever answers "pass" proves nothing, so the cases that matter
// are the refusals.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { advisoriesFrom, judge, validateExceptions } from './audit-gate.mjs'

const TODAY = '2026-12-07'
const report = {
  metadata: { vulnerabilities: {} },
  vulnerabilities: {
    zod: { via: [{ source: 1, severity: 'high', url: 'https://github.com/advisories/GHSA-aaaa', title: 'zod issue' }] },
    inngest: { via: ['zod'] },
    tiny: { via: [{ source: 2, severity: 'moderate', url: 'https://github.com/advisories/GHSA-mmmm', title: 'minor' }] },
    big: { via: [{ source: 3, severity: 'critical', url: 'https://github.com/advisories/GHSA-cccc', title: 'bad' }] },
  },
}
const ok = (advisory, over = {}) => ({
  advisory,
  package: 'p via q, not shipped',
  reason: 'not_reachable',
  approved_by: 'paulo@aranis.ai',
  expires: '2027-01-31',
  ticket: 'SCRUM-1131',
  ...over,
})

test('reads high and critical advisories, and only those', () => {
  assert.deepEqual(advisoriesFrom(report).map((a) => a.id).sort(), ['GHSA-aaaa', 'GHSA-cccc'])
})

test('blocks an advisory nobody excused, fix or no fix', () => {
  const { blocking } = judge(advisoriesFrom(report), [ok('GHSA-aaaa')], TODAY)
  assert.deepEqual(blocking.map((a) => a.id), ['GHSA-cccc'])
})

test('blocks an excused advisory once the exception has expired', () => {
  const { blocking } = judge(advisoriesFrom(report), [ok('GHSA-aaaa', { expires: '2026-12-06' }), ok('GHSA-cccc')], TODAY)
  assert.deepEqual(blocking.map((a) => a.id), ['GHSA-aaaa'])
})

test('passes when every advisory has a valid exception, and names the stale ones', () => {
  const { blocking, stale } = judge(advisoriesFrom(report), [ok('GHSA-aaaa'), ok('GHSA-cccc'), ok('GHSA-gone')], TODAY)
  assert.deepEqual(blocking, [])
  assert.deepEqual(stale.map((e) => e.advisory), ['GHSA-gone'])
})

test('accepts a complete exception', () => {
  for (const reason of ['accepted_risk', 'not_reachable', 'no_fix']) {
    const { valid, problems } = validateExceptions([ok('GHSA-aaaa', { reason })], TODAY)
    assert.equal(valid.length, 1)
    assert.deepEqual(problems, [])
  }
})

test('rejects an exception without reason, approved_by or ticket', () => {
  for (const field of ['reason', 'approved_by', 'ticket', 'package', 'expires']) {
    const e = ok('GHSA-aaaa')
    delete e[field]
    const { valid, problems } = validateExceptions([e], TODAY)
    assert.equal(valid.length, 0, field)
    assert.match(problems[0], new RegExp(`missing ${field}`))
  }
})

test('rejects a wrong reason, approver, ticket or date', () => {
  const cases = [
    [{ reason: 'because' }, /reason/],
    [{ approved_by: 'someone@gmail.com' }, /approved_by/],
    [{ approved_by: 'Paulo' }, /approved_by/],
    [{ ticket: 'JIRA-1' }, /ticket/],
    [{ expires: '31/01/2027' }, /YYYY-MM-DD/],
    [{ expires: '2027-03-08' }, /more than 90 days/],
  ]
  for (const [over, why] of cases) {
    const { valid, problems } = validateExceptions([ok('GHSA-aaaa', over)], TODAY)
    assert.equal(valid.length, 0, JSON.stringify(over))
    assert.match(problems[0], why)
  }
})

test('an invalid exception excuses nothing', () => {
  const { valid } = validateExceptions([ok('GHSA-aaaa', { approved_by: '' }), ok('GHSA-cccc')], TODAY)
  const { blocking } = judge(advisoriesFrom(report), valid, TODAY)
  assert.deepEqual(blocking.map((a) => a.id), ['GHSA-aaaa'])
})

test('the exceptions file must be an array', () => {
  assert.equal(validateExceptions({}, TODAY).problems.length, 1)
})


test('a report npm audit could not produce fails instead of passing', () => {
  assert.throws(() => advisoriesFrom({ error: { code: 'ENOLOCK', summary: 'This command requires an existing lockfile.' } }), /ENOLOCK/)
  assert.throws(() => advisoriesFrom({}), /no vulnerabilities/)
  assert.throws(() => advisoriesFrom({ vulnerabilities: {} }), /no vulnerabilities/)
  assert.deepEqual(advisoriesFrom({ vulnerabilities: {}, metadata: {} }), [])
})
