import { readFileSync } from 'node:fs'

const reportOnly = process.argv[2] === '--report'
try {
  const report = JSON.parse(readFileSync(0, 'utf8'))
  const counts = report.metadata?.vulnerabilities
  const dependencies = report.metadata?.dependencies
  if (
    report.error ||
    report.auditReportVersion !== 2 ||
    !report.vulnerabilities ||
    !Number.isInteger(counts?.high) ||
    !Number.isInteger(counts?.critical) ||
    (reportOnly && !(dependencies?.dev > 0))
  ) {
    throw new Error('missing or invalid npm audit report')
  }
  console.log(
    `npm audit: ${counts.high} high, ${counts.critical} critical${reportOnly ? ' (full tree; report only)' : ' (production)'}`,
  )
  if (!reportOnly && (counts.high > 0 || counts.critical > 0))
    process.exitCode = 1
} catch (error) {
  console.error(`npm audit: ${error.message}`)
  process.exitCode = 2
}
