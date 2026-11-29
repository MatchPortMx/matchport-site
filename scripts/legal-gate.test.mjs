import assert from 'node:assert/strict'
import test from 'node:test'
import { versionProblem } from './legal-gate.mjs'

/**
 * Hermetic probe for the legal-gate version clause (round-1 fold 🏛️L1),
 * mirroring scripts/audit-probe.test.mjs: run by the legal-gate CI job
 * (`node --test`). Importing legal-gate.mjs must not execute the gate (the
 * script's main-guard); this probe pins the version clause itself because
 * the repo's real documents are still drafts — their end-to-end path can
 * never exercise the approved-status floor.
 */
test('legal-gate.version_floor_approved', () => {
  // Approved + internal label → the version clause BLOCKS the gate.
  assert.ok(versionProblem('approved', 'AP-INT-2026-12-v0.1'))
  // Approved + pre-release major without the INT marker → BLOCKS too.
  assert.ok(versionProblem('approved', 'TC-2026-11-v0.1'))
  assert.ok(versionProblem('approved', 'AP-2026-12-0.9'))
  assert.ok(versionProblem('approved', 'v0.1'))
  // Approved + a real release → passes the version clause.
  assert.equal(versionProblem('approved', 'AP-2026-12-v1.0'), null)
  assert.equal(versionProblem('approved', 'TC-2026-12-v1.0'), null)
  assert.equal(versionProblem('approved', 'AP-2026-12-v2.3'), null)
  // Draft behavior is unchanged: internal/pre-release labels stay
  // draft-only (the status check blocks drafts on main).
  assert.equal(versionProblem('draft', 'AP-INT-2026-11-v0.1'), null)
  assert.equal(versionProblem('draft', 'TC-2026-11-v0.1'), null)
})

test('legal-gate.version_shape_rules', () => {
  // The shared shape rules still reject regardless of status.
  assert.ok(versionProblem('approved', ''))
  assert.ok(versionProblem('draft', 'AP-PLACEHOLDER-2026'))
  assert.ok(versionProblem('approved', 'AP-draft-2026-v1.0'))
  assert.ok(versionProblem('draft', 'v0'))
  assert.ok(versionProblem('approved', 'AP-2026-12-v1.0-tbd'))
})
