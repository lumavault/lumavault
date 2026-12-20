import { create } from '@bufbuild/protobuf'
import {
  CatalogKind,
  CatalogSearchResultSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { screen, within } from '@testing-library/react'
import { SimilarTitles } from '#/components/title/similar-titles'
import { renderComponent } from '#test/support/render-component'
import { describe, expect, it } from 'vitest'

const TITLES = [
  create(CatalogSearchResultSchema, {
    tmdbId: 11,
    kind: CatalogKind.MOVIE,
    title: 'Interstellar',
    inLibrary: true,
    libraryId: 'm1',
  }),
  create(CatalogSearchResultSchema, {
    tmdbId: 22,
    kind: CatalogKind.SERIES,
    title: 'Dark',
    inLibrary: true,
    libraryId: 's1',
  }),
  create(CatalogSearchResultSchema, {
    tmdbId: 33,
    kind: CatalogKind.MOVIE,
    title: 'Sicario',
  }),
  create(CatalogSearchResultSchema, {
    tmdbId: 44,
    kind: CatalogKind.SERIES,
    title: 'Dune Prophecy',
  }),
]

describe('SimilarTitles', () => {
  it('shows every title in stored order, each linking to the right page', async () => {
    renderComponent(<SimilarTitles titles={TITLES} />)

    const row = await screen.findByRole('region', { name: 'More like this' })
    const links = within(row)
      .getAllByRole('link')
      .map((link) => [
        link.getAttribute('aria-label'),
        link.getAttribute('href'),
      ])
    expect(links).toEqual([
      ['Interstellar', '/movie/m1'],
      ['Dark', '/series/s1'],
      ['Sicario', '/title/movie/33'],
      ['Dune Prophecy', '/title/series/44'],
    ])
  })

  it('gives each card a My List button and no request button', async () => {
    renderComponent(<SimilarTitles titles={TITLES} />)

    const row = await screen.findByRole('region', { name: 'More like this' })
    expect(
      within(row).getAllByRole('button', { name: /^My List: / }),
    ).toHaveLength(4)
    expect(within(row).queryByRole('button', { name: /request/i })).toBeNull()
  })

  it('is hidden when there are no similar titles', () => {
    renderComponent(<SimilarTitles titles={[]} />)

    expect(screen.queryByRole('region', { name: 'More like this' })).toBeNull()
  })
})
