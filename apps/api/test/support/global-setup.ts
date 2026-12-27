import { randomUUID } from 'node:crypto'
import type { TestProject } from 'vitest/node'

import { createSchemaTemplate, dropRunDatabases } from './db.js'

declare module 'vitest' {
  export interface ProvidedContext {
    testRunId: string
  }
}

// Test files only close their pools; the databases of this run are dropped here, once, after
// every worker has exited. Each drop forces a Postgres checkpoint, and checkpoints run one at a
// time, so dropping inside afterAll hooks queued them and timed out tests under load.
// The schema template is built once per vitest process, so watch mode needs a restart to pick
// up edits under src/db/schemas.
export default async function setup(project: TestProject) {
  const runId = randomUUID().replaceAll('-', '').slice(0, 8)
  try {
    await createSchemaTemplate(runId)
  } catch (err) {
    // A failed push throws before the teardown is returned, so drop the template here.
    await dropRunDatabases(runId)
    throw err
  }
  project.provide('testRunId', runId)
  return () => dropRunDatabases(runId)
}
