#!/usr/bin/env node
import path from 'node:path'
import { runQuickCartFixtureJourney } from './src/quickCartFixture.js'

const args = process.argv.slice(2)
if (args.includes('--help') || args.includes('-h')) {
  console.log('Usage: npm run test:quickcart-fixture [-- --output DIR] [--video]')
  console.log('Runs an isolated real-Chromium QuickCart fixture. No live account or OTP is used.')
  process.exit(0)
}
const outputIndex = args.indexOf('--output')
const outputDirectory = outputIndex >= 0 ? args[outputIndex + 1] : undefined
if (outputIndex >= 0 && !outputDirectory) {
  console.error('Usage: --output requires a directory')
  process.exit(2)
}
try {
  const result = await runQuickCartFixtureJourney({
    outputDirectory: outputDirectory ? path.resolve(outputDirectory) : undefined,
    createVideo: args.includes('--video'),
  })
  console.log(JSON.stringify({
    ok: true,
    reportPath: result.reportPath,
    outputDirectory: result.outputDirectory,
    mode: result.report.mode,
    liveAccount: false,
    steps: result.report.steps,
    formSubmissions: result.report.formSubmissions,
    ordersCreated: result.report.ordersCreated,
    paymentsCreated: result.report.paymentsCreated,
    videoPath: result.videoPath,
    captionsPath: result.captionsPath,
  }, null, 2))
} catch (error) {
  // Do not print request bodies, credentials, OTP values, or fixture state.
  const details = {
    name: error?.name || 'Error', code: error?.code || null,
    reportPath: error?.reportPath || null,
  }
  if (args.includes('--video')) details.note = 'Video rendering requires the FFmpeg and Phonon runtime assets; the fixture report is retained when available.'
  console.error('QuickCart fixture failed', details)
  process.exitCode = 1
}
