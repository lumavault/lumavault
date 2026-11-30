import pg from 'pg'

const DEFAULT_EXPIRY_BACKDATE_MS = 60 * 60 * 1000

async function withPgClient<T>(
  databaseUrl: string,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({ connectionString: databaseUrl })
  await client.connect()
  try {
    return await fn(client)
  } finally {
    await client.end()
  }
}

function assertValidMemberLimit(memberLimit: number): void {
  if (!Number.isInteger(memberLimit) || memberLimit < 1) {
    throw new Error(
      `memberLimit must be an integer >= 1, received ${String(memberLimit)}`,
    )
  }
}

async function lookupHouseholdIdByOwnerEmail(
  client: pg.Client,
  ownerEmail: string,
): Promise<string> {
  const res = await client.query<{ organization_id: string }>(
    `select m.organization_id
     from auth.member m
     inner join auth."user" u on u.id = m.user_id
     where lower(u.email) = lower($1) and m.role = 'owner'
     limit 1`,
    [ownerEmail],
  )
  const row = res.rows[0]
  if (!row) {
    throw new Error(`no household found for owner email ${ownerEmail}`)
  }
  return row.organization_id
}

async function updateHouseholdMemberLimit(
  client: pg.Client,
  householdId: string,
  memberLimit: number,
): Promise<void> {
  const res = await client.query(
    `update iam.households
     set member_limit = $2, updated_at = now()
     where household_id = $1`,
    [householdId, memberLimit],
  )
  if (res.rowCount !== 1) {
    throw new Error(
      `expected 1 household row for household_id ${householdId}, updated ${res.rowCount ?? 0}`,
    )
  }
}

// auth.invitation.expires_at is timestamp without time zone, so serialize UTC via toISOString.
export async function backdateInviteExpiry(
  databaseUrl: string,
  inviteId: string,
  expiresAt: Date = new Date(Date.now() - DEFAULT_EXPIRY_BACKDATE_MS),
): Promise<void> {
  if (Number.isNaN(expiresAt.getTime())) {
    throw new Error('expiresAt must be a valid Date')
  }
  await withPgClient(databaseUrl, async (client) => {
    const res = await client.query(
      `update auth.invitation
       set expires_at = $2
       where id = $1`,
      [inviteId, expiresAt.toISOString()],
    )
    if (res.rowCount !== 1) {
      throw new Error(
        `expected 1 invitation row for id ${inviteId}, updated ${res.rowCount ?? 0}`,
      )
    }
  })
}

export async function getHouseholdIdByOwnerEmail(
  databaseUrl: string,
  ownerEmail: string,
): Promise<string> {
  return withPgClient(databaseUrl, (client) =>
    lookupHouseholdIdByOwnerEmail(client, ownerEmail),
  )
}

export async function setHouseholdMemberLimit(
  databaseUrl: string,
  householdId: string,
  memberLimit: number,
): Promise<void> {
  assertValidMemberLimit(memberLimit)
  await withPgClient(databaseUrl, (client) =>
    updateHouseholdMemberLimit(client, householdId, memberLimit),
  )
}

export async function setHouseholdMemberLimitByOwnerEmail(
  databaseUrl: string,
  ownerEmail: string,
  memberLimit: number,
): Promise<void> {
  assertValidMemberLimit(memberLimit)
  await withPgClient(databaseUrl, async (client) => {
    const householdId = await lookupHouseholdIdByOwnerEmail(client, ownerEmail)
    await updateHouseholdMemberLimit(client, householdId, memberLimit)
  })
}

// Removes the user's membership and reopens the invite so JoinHousehold enforces member_limit.
export async function detachMemberAndReopenInvite(
  databaseUrl: string,
  email: string,
  inviteId: string,
): Promise<void> {
  await withPgClient(databaseUrl, async (client) => {
    await client.query('begin')
    try {
      const deleteRes = await client.query(
        `delete from auth.member m
         using auth."user" u
         where m.user_id = u.id and lower(u.email) = lower($1)`,
        [email],
      )
      if (deleteRes.rowCount !== 1) {
        throw new Error(
          `expected 1 member row for email ${email}, deleted ${deleteRes.rowCount ?? 0}`,
        )
      }

      const updateRes = await client.query(
        `update auth.invitation
         set status = 'pending'
         where id = $1`,
        [inviteId],
      )
      if (updateRes.rowCount !== 1) {
        throw new Error(
          `expected 1 invitation row for id ${inviteId}, updated ${updateRes.rowCount ?? 0}`,
        )
      }

      await client.query('commit')
    } catch (err) {
      await client.query('rollback').catch(() => {})
      throw err
    }
  })
}
