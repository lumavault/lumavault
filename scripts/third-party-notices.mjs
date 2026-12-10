#!/usr/bin/env node
// Regenerates THIRD_PARTY_NOTICES.md from the dependencies that ship in a build:
// Go modules linked into the binaries, production npm packages, and Swift packages.
// Run through make notices after changing dependencies.
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const run = (cmd, args) =>
  execFileSync(cmd, args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })

// Go and Swift packages do not declare a license id, so read it off the license file.
const LICENSE_MARKERS = [
  ['Mozilla Public License Version 2.0', 'MPL-2.0'],
  ['Mozilla Public License, version 2.0', 'MPL-2.0'],
  ['Apache License', 'Apache-2.0'],
  ['GNU LESSER GENERAL PUBLIC LICENSE', 'LGPL'],
  ['GNU AFFERO GENERAL PUBLIC LICENSE', 'AGPL'],
  ['GNU GENERAL PUBLIC LICENSE', 'GPL'],
  ['Permission is hereby granted, free of charge', 'MIT'],
  ['Permission to use, copy, modify, and/or distribute', 'ISC'],
  ['Permission to use, copy, modify, and distribute', 'ISC'],
  ['This is free and unencumbered software', 'Unlicense'],
  ['CC0 1.0 Universal', 'CC0-1.0'],
]

const PLATFORM_SUFFIX =
  /(^|[-/])(darwin|linux|linuxmusl|win32)-(arm64|arm|x64|ia32)$/

function detectLicense(dir) {
  const file = readdirSync(dir).find((name) =>
    /^(licen[sc]e|copying)(\.|$)/i.test(name),
  )
  if (!file) return 'No license file'
  const text = readFileSync(join(dir, file), 'utf8').replace(/\s+/g, ' ')
  for (const [marker, id] of LICENSE_MARKERS) {
    if (text.includes(marker)) return id
  }
  if (text.includes('Redistribution and use in source and binary forms')) {
    return /neither the name/i.test(text) ? 'BSD-3-Clause' : 'BSD-2-Clause'
  }
  return 'UNKNOWN'
}

function goModules() {
  const out = run('go', [
    'list',
    '-deps',
    '-f',
    '{{with .Module}}{{if not .Main}}{{.Path}}\t{{.Version}}\t{{.Dir}}{{end}}{{end}}',
    './core/...',
    './services/downloader/...',
  ])
  const rows = new Map()
  for (const line of out.split('\n').filter(Boolean)) {
    const [path, version, dir] = line.split('\t')
    rows.set(path, [path, version, detectLicense(dir)])
  }
  return [...rows.values()]
}

function npmPackages() {
  const byLicense = JSON.parse(
    run('pnpm', ['-r', 'licenses', 'list', '--prod', '--json']),
  )
  const rows = []
  for (const [license, packages] of Object.entries(byLicense)) {
    for (const pkg of packages) {
      if (pkg.name.startsWith('@lumavault/')) continue
      // Native packages install one build per platform; name them all so the file is the same on every machine.
      const name = pkg.name.replace(PLATFORM_SUFFIX, '$1*')
      rows.push([name, pkg.versions.join(', '), license])
    }
  }
  return rows
}

function swiftPackages() {
  const rows = new Map()
  const walk = (node) => {
    for (const dep of node.dependencies ?? []) {
      rows.set(dep.identity, [
        dep.url.replace(/\.git$/, ''),
        dep.version,
        detectLicense(dep.path),
      ])
      walk(dep)
    }
  }
  walk(
    JSON.parse(
      run('swift', ['package', 'show-dependencies', '--format', 'json']),
    ),
  )
  return [...rows.values()]
}

function table(rows) {
  const sorted = rows.sort((a, b) => a[0].localeCompare(b[0], 'en'))
  return [
    '| Package | Version | License |',
    '| :-- | :-- | :-- |',
    ...sorted.map((row) => `| ${row.join(' | ')} |`),
  ].join('\n')
}

const doc = `# Third-Party Notices

LumaVault builds on the open source packages listed below. Each one belongs to its authors and is used under the license shown. The full license text for a package is in its source, which you can find by its name.

This file is generated. Run \`make notices\` after changing dependencies, and do not edit it by hand.

## Source for MPL-2.0 packages

Packages under the Mozilla Public License 2.0 are used unmodified. Their source is available at the Go module path shown in the table, for example https://github.com/anacrolix/torrent.

## Go modules

Linked into the Gateway and downloader binaries.

${table(goModules())}

## npm packages

Production dependencies of the API and the web apps.

${table(npmPackages())}

## Swift packages

Used by the Swift SDK and the Apple apps.

${table(swiftPackages())}
`

writeFileSync(join(root, 'THIRD_PARTY_NOTICES.md'), doc)
