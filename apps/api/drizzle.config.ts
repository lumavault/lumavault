import { defineConfig } from 'drizzle-kit'

import { MIGRATIONS_DIR_NAME, MIGRATIONS_TABLE } from './src/db/constants.js'
import { parseSchemaName } from './src/db/index.js'

// Set DB_SCHEMA to target one Postgres schema at a time, for example:
// DB_SCHEMA=iam pnpm db:generate
const schema = parseSchemaName(process.env.DB_SCHEMA)

export default defineConfig({
  dialect: 'postgresql',
  schema: [
    `./src/db/schemas/${schema}.ts`,
    `./src/db/schemas/${schema}/**/*.ts`,
  ],
  out: `./${MIGRATIONS_DIR_NAME}/${schema}`,
  schemaFilter: [schema],
  migrations: {
    schema,
    table: MIGRATIONS_TABLE,
  },
  dbCredentials: { url: process.env.DATABASE_URL ?? '' },
  strict: true,
})
