import {
  RequestStatus,
  ViewerStep,
  type MyRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  airDateIn,
  SEED_MOVIES,
  SEED_SHOWS,
} from '#/seed/cinema-requests-titles'
import { SEED_MEMBER } from '#/seed/constants'
import { scenarios } from '#/seed/index'
import { signInByMagicLink } from '#/seed/session'
import { startSeedStack, type SeedStack } from '#test/support/seed-stack'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// Every request the member has after a run, as its title and the step the member sees.
const SEEDED = [
  'Arrived Today: READY',
  'Arrived Yesterday: READY',
  'Downloaded Twice: READY',
  'Downloaded Twice: WAITING_IN_LINE (auto)',
  'Downloading: DOWNLOADING',
  'First Arrival: READY',
  'In Line: WAITING_IN_LINE',
  'Not Aired Yet: WAITING_FOR_RELEASE (auto)',
  'Ready in a Minute: DOWNLOADING',
  'Second Arrival: READY',
  'Seed Failed Movie (2019): UNAVAILABLE',
  'Seed Old Ready Movie (2020): READY',
  'Seed Queued Movie (2021): WAITING_IN_LINE',
  'Seed Ready Movie (2022): READY',
  'Seed Twice Failed Movie (2018): UNAVAILABLE',
  'Seed Twice Failed Movie (2018): UNAVAILABLE',
  'Third Arrival: READY',
]

function rows(requests: MyRequest[]): string[] {
  return requests
    .map((request) => {
      const title = request.episodeTitle || request.displayTitle
      const auto = request.autoQueued ? ' (auto)' : ''
      return `${title}: ${ViewerStep[request.step]}${auto}`
    })
    .sort()
}

const mixedShowEpisode = (episodeNumber: number) => ({
  target: {
    case: 'episode' as const,
    value: {
      tmdbSeriesId: SEED_SHOWS[0].tmdbId,
      seasonNumber: 1,
      episodeNumber,
    },
  },
})
const queuedMovie = {
  target: { case: 'tmdbMovieId' as const, value: SEED_MOVIES[0].tmdbId },
}

describe('cinema-requests seed scenario', () => {
  let stack: SeedStack

  beforeAll(async () => {
    stack = await startSeedStack('requests')
  }, 180_000)

  afterAll(async () => {
    await stack?.close()
  }, 60_000)

  it('gives the member every request state and finishes an episode, and a second run puts it all back', async () => {
    // The scenario adds the member too. Adding them first lets the test sign in before it runs.
    await scenarios['household-member'](stack.ctx)
    const { cinemaSources } = await signInByMagicLink(
      stack.ctx,
      SEED_MEMBER.email,
      SEED_MEMBER.name,
    )
    const listed = async () =>
      rows((await cinemaSources.listMyRequests({})).requests)
    // The status says whether the episode has a file, and the step what its job is doing.
    const finishing = async () => {
      const { titles } = await cinemaSources.getRequestStatuses({
        targets: [mixedShowEpisode(4)],
      })
      return `${RequestStatus[titles[0]!.status]} ${ViewerStep[titles[0]!.step]}`
    }

    for (let run = 0; run < 2; run++) {
      const stop = new AbortController()
      const running = scenarios['cinema-requests']({
        ...stack.ctx,
        signal: stop.signal,
      })
      try {
        // The second run takes the finished episode's file away and starts its download over.
        await expect
          .poll(listed, { timeout: 120_000, interval: 1_000 })
          .toEqual(SEEDED)
        expect(await finishing()).toBe('PREPARING DOWNLOADING')
        if (run > 0) {
          continue
        }

        const { requests } = await cinemaSources.listMyRequests({})
        expect(requests.map((r) => r.airDate).filter(Boolean)).toEqual([
          airDateIn(14),
        ])

        // The percent and the time left come from the scenario's reports. On an empty stack
        // the three jobs in line are the scenario's, the movie last.
        for await (const { titles } of cinemaSources.watchRequestStats(
          { targets: [mixedShowEpisode(3), queuedMovie] },
          { signal: AbortSignal.timeout(60_000) },
        )) {
          const [downloading, queued] = titles
          if (!downloading?.percent || !downloading.live?.secondsLeft) {
            continue
          }
          expect(queued?.placeInLine).toBe(3)
          break
        }

        await expect
          .poll(finishing, { timeout: 120_000, interval: 2_000 })
          .toBe('READY READY')
        expect(await listed()).toContain('Ready in a Minute: READY')
      } finally {
        stop.abort()
        await running
      }
    }
  }, 480_000)
})
