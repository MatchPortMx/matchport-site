import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

test('audit.dev_dependencies_scanned', () => {
  const report = {
    auditReportVersion: 2,
    vulnerabilities: {},
    metadata: {
      dependencies: { dev: 1 },
      vulnerabilities: { high: 0, critical: 0 },
    },
  }
  const gate = (...args) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./audit-gate.mjs', import.meta.url)), ...args],
      {
        input: JSON.stringify(report),
        encoding: 'utf8',
      },
    ).status

  assert.equal(gate(), 0)
  // Known high-severity GHSA-jf85-cpcp-j695; inserted only into an in-memory
  // npm audit JSON fixture, never into the dependency tree or registry.
  report.vulnerabilities.lodash = {
    name: 'lodash',
    severity: 'high',
    via: [
      {
        severity: 'high',
        url: 'https://github.com/advisories/GHSA-jf85-cpcp-j695',
      },
    ],
  }
  report.metadata.vulnerabilities.high = 1
  assert.equal(gate(), 1)
  assert.equal(gate('--report'), 0)
  report.metadata.dependencies.dev = 0
  assert.equal(gate('--report'), 2)
})
