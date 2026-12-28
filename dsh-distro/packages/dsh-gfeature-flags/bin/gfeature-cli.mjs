#!/usr/bin/env node
import { runGFeatureCli } from '../lib/cli.js'

const code = await runGFeatureCli(process.argv.slice(2))
process.exitCode = code
