import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import { ListMediaFilesResponseSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  EvictionFactorKind,
  EvictionSchema,
  ListEvictionsResponseSchema,
  ListSourcesResponseSchema,
  type ListEvictionsRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { formatDateTime } from '#/lib/format'
import { renderPortal } from '#test/support/render-portal'
import { superAdminViewer } from '#test/support/viewers'
import { describe, expect, it } from 'vitest'

const GIB = 1024n * 1024n * 1024n
const HEAT_LAST_ACTIVITY = new Date('2026-09-14T18:30:00Z')

type EvictionInit = MessageInitShape<typeof EvictionSchema>

const HEAT: EvictionInit = {
  id: 'ev-heat',
  target: { target: { case: 'tmdbMovieId', value: 949 } },
  displayTitle: 'Heat (1995)',
  sizeBytes: 12n * GIB,
  lastActivityAt: timestampFromDate(HEAT_LAST_ACTIVITY),
  evictedAt: timestampFromDate(new Date('2026-12-01T03:00:00Z')),
}

const ALIEN: EvictionInit = {
  id: 'ev-alien',
  displayTitle: 'Alien (1979)',
  sizeBytes: 9n * GIB,
  lastActivityAt: timestampFromDate(new Date('2026-07-01T12:00:00Z')),
  evictedAt: timestampFromDate(new Date('2026-12-02T03:00:00Z')),
  keepScore: 0.4,
  factors: [
    { kind: EvictionFactorKind.FAIR_SHARE, value: -1.5 },
    { kind: EvictionFactorKind.PLAYS, value: 0 },
    { kind: EvictionFactorKind.REQUESTS, value: 2 },
    { kind: EvictionFactorKind.RECENTLY_ADDED, value: 0.2 },
  ],
}

// Every other bonus is present, so the only reason left is My List.
const ARRIVAL: EvictionInit = {
  id: 'ev-arrival',
  displayTitle: 'Arrival (2016)',
  sizeBytes: 8n * GIB,
  lastActivityAt: timestampFromDate(new Date('2026-07-01T12:00:00Z')),
  evictedAt: timestampFromDate(new Date('2026-12-03T03:00:00Z')),
  keepScore: 0.9,
  factors: [
    { kind: EvictionFactorKind.PLAYS, value: 0.1 },
    { kind: EvictionFactorKind.REQUESTS, value: 0.2 },
    { kind: EvictionFactorKind.PARTLY_WATCHED, value: 0.3 },
    { kind: EvictionFactorKind.RECENTLY_ADDED, value: 0.1 },
  ],
}

const DUNE: EvictionInit = {
  id: 'ev-dune',
  displayTitle: 'Dune S01E02',
  sizeBytes: 3n * GIB,
  lastActivityAt: timestampFromDate(new Date('2026-08-02T09:00:00Z')),
  evictedAt: timestampFromDate(new Date('2026-11-30T03:00:00Z')),
}

function renderEvictions(pages: Record<string, ListEvictionsResponseInit>) {
  const calls = { list: [] as ListEvictionsRequest[] }
  renderPortal({
    initialPath: '/admin/cinema?tab=evictions',
    iamHandlers: { getViewer: () => superAdminViewer() },
    cinemaHandlers: {
      listMediaFiles: () => create(ListMediaFilesResponseSchema, {}),
    },
    sourcesHandlers: {
      listSources: () => create(ListSourcesResponseSchema, {}),
      listEvictions: (req) => {
        calls.list.push(req)
        if (req.query === 'boom') {
          throw new ConnectError('evictions down', Code.Unavailable)
        }
        return create(ListEvictionsResponseSchema, pages[req.pageToken] ?? {})
      },
    },
  })
  return calls
}

type ListEvictionsResponseInit = MessageInitShape<
  typeof ListEvictionsResponseSchema
>

function evictionsCard() {
  const card = screen
    .getByText('Evictions', { selector: '[data-slot="card-title"]' })
    .closest<HTMLElement>('[data-slot="card"]')
  if (!card) throw new Error('Evictions card not found')
  return within(card)
}

describe('Cinema evictions card', () => {
  it('lists each eviction with its title, size, and last activity', async () => {
    const calls = renderEvictions({ '': { evictions: [HEAT, DUNE] } })

    expect(await screen.findByText('Heat (1995)')).toBeInTheDocument()
    expect(calls.list[0]?.pageToken).toBe('')

    const heat = screen.getByRole('row', { name: /^Heat/ })
    expect(within(heat).getByText('12 GB')).toBeInTheDocument()
    expect(
      within(heat).getByText(formatDateTime(HEAT_LAST_ACTIVITY)),
    ).toBeInTheDocument()
    expect(screen.getByRole('row', { name: /^Dune/ })).toBeInTheDocument()
  })

  it('shows the top reasons for a ranked eviction and none for an old one', async () => {
    renderEvictions({ '': { evictions: [ALIEN, HEAT] } })

    const alien = await screen.findByRole('row', { name: /^Alien/ })
    expect(
      within(alien).getByText('Requester over fair share'),
    ).toBeInTheDocument()
    expect(within(alien).getByText('Not played recently')).toBeInTheDocument()
    expect(
      within(alien).getByText('Nobody partway through'),
    ).toBeInTheDocument()
    expect(within(alien).queryByText('No requests')).not.toBeInTheDocument()
    expect(
      within(alien).queryByText('Not added recently'),
    ).not.toBeInTheDocument()

    const heat = screen.getByRole('row', { name: /^Heat/ })
    expect(
      within(heat).queryByText('Not played recently'),
    ).not.toBeInTheDocument()
    expect(
      within(heat).queryByText('Requester over fair share'),
    ).not.toBeInTheDocument()
  })

  it("says a ranked eviction was not on anyone's My List", async () => {
    renderEvictions({ '': { evictions: [ARRIVAL] } })

    const arrival = await screen.findByRole('row', { name: /^Arrival/ })
    expect(
      within(arrival).getByText("Not on anyone's My List"),
    ).toBeInTheDocument()
    expect(
      within(arrival).queryByText('Not played recently'),
    ).not.toBeInTheDocument()
  })

  it('opens the evictions table in a full view', async () => {
    renderEvictions({ '': { evictions: [HEAT, ALIEN] } })
    await screen.findByText('Heat (1995)')

    fireEvent.click(
      evictionsCard().getByRole('button', { name: 'Maximize Evictions' }),
    )

    const view = await screen.findByRole('dialog', { name: 'Evictions' })
    expect(within(view).getByRole('row', { name: /^Heat/ })).toBeInTheDocument()
    expect(
      within(view).getByRole('row', { name: /^Alien/ }),
    ).toBeInTheDocument()
  })

  it('says when nothing has been evicted', async () => {
    renderEvictions({})

    expect(await screen.findByText('Nothing evicted yet.')).toBeInTheDocument()
  })

  it('pages through older evictions', async () => {
    const calls = renderEvictions({
      '': { evictions: [HEAT], nextPageToken: 'page-2' },
      'page-2': { evictions: [DUNE] },
    })
    await screen.findByText('Heat (1995)')

    fireEvent.click(evictionsCard().getByRole('button', { name: 'Next' }))

    expect(await screen.findByText('Dune S01E02')).toBeInTheDocument()
    expect(calls.list.at(-1)?.pageToken).toBe('page-2')
    expect(screen.queryByText('Heat (1995)')).not.toBeInTheDocument()
  })

  it('keeps the search box after a failed search, so it can be cleared', async () => {
    renderEvictions({ '': { evictions: [HEAT] } })
    await screen.findByText('Heat (1995)')

    fireEvent.change(screen.getByLabelText('Search evicted titles'), {
      target: { value: 'boom' },
    })
    expect(await screen.findByText(/evictions down/)).toBeInTheDocument()

    fireEvent.click(evictionsCard().getByRole('button', { name: 'Clear' }))
    expect(await screen.findByText('Heat (1995)')).toBeInTheDocument()
  })

  it('searches every eviction on the server, from the first page', async () => {
    const calls = renderEvictions({
      '': { evictions: [HEAT], nextPageToken: 'page-2' },
      'page-2': { evictions: [DUNE] },
    })
    await screen.findByText('Heat (1995)')
    fireEvent.click(evictionsCard().getByRole('button', { name: 'Next' }))
    await screen.findByText('Dune S01E02')

    fireEvent.change(screen.getByLabelText('Search evicted titles'), {
      target: { value: 'heat' },
    })
    await waitFor(() =>
      expect(calls.list.at(-1)).toMatchObject({ query: 'heat', pageToken: '' }),
    )
  })
})
