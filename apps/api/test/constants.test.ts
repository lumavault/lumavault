import { readFile } from 'node:fs/promises'
import { OLDEST_APP_VERSION } from '#/constants.js'
import { expect, it } from 'vitest'

const PROJECT = new URL(
  '../../cinema/apple/LumaVaultCinema.xcodeproj/project.pbxproj',
  import.meta.url,
)

// The server promises to work with apps one milestone release back, and no further. A milestone
// raises the first or second number; v0.1.0 is the first release, so nothing is older.
function oldestAllowed(appVersion: string): RegExp {
  const [major, minor] = appVersion.split('.').map(Number) as [number, number]
  if (major === 0 && minor <= 1) {
    return /^0\.1\.0$/
  }
  // The milestone before a new first number could be any, such as 0.9 before 1.0.
  return minor > 0
    ? new RegExp(`^${major}\\.${minor - 1}\\.0$`)
    : new RegExp(`^${major - 1}\\.\\d+\\.0$`)
}

it('supports Cinema Apple apps exactly one milestone release back', async () => {
  const project = await readFile(PROJECT, 'utf8')
  const versions = new Set(
    [...project.matchAll(/MARKETING_VERSION = ([^;]+);/g)].map((m) => m[1]!),
  )
  expect([...versions], 'every target has the same version').toHaveLength(1)
  const [appVersion] = [...versions] as [string]
  expect(appVersion).toMatch(/^\d+\.\d+\.\d+$/)
  expect(
    OLDEST_APP_VERSION,
    `OLDEST_APP_VERSION must be the milestone before ${appVersion}`,
  ).toMatch(oldestAllowed(appVersion))
})

it.each([
  ['0.1.0', '0.1.0'],
  ['0.1.3', '0.1.0'],
  ['0.2.0', '0.1.0'],
  ['0.3.1', '0.2.0'],
  ['1.0.0', '0.9.0'],
  ['1.1.0', '1.0.0'],
])('an app at %s allows %s as the oldest', (app, oldest) => {
  expect(oldest).toMatch(oldestAllowed(app))
})

it.each([
  ['0.2.0', '0.2.0'],
  ['0.3.0', '0.1.0'],
  ['0.3.1', '0.2.1'],
])('an app at %s refuses %s as the oldest', (app, oldest) => {
  expect(oldest).not.toMatch(oldestAllowed(app))
})
