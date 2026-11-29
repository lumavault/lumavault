#!/usr/bin/env node

import 'tsx/esm'

const { runCli } = await import('./index.ts')
process.exitCode = await runCli(process.argv.slice(2))
