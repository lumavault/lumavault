import { CrewRole } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { CastAndCrew } from '#/components/title/cast-and-crew'
import { initials } from '#/components/title/person-card'
import {
  makeCast,
  makeCrew,
  makeDetails,
  NO_DETAILS,
} from '#test/support/cinema-details'
import { getParagraph } from '#test/support/paragraph'
import { renderComponent } from '#test/support/render-component'
import { afterEach, describe, expect, it, vi } from 'vitest'

describe('CastAndCrew', () => {
  it('shows each cast member with a character and the crew line', async () => {
    const { cast, crew } = makeDetails()
    renderComponent(<CastAndCrew cast={cast} crew={crew} />)

    expect(
      await screen.findByRole('heading', { name: 'Cast' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Amy Adams')).toBeInTheDocument()
    expect(screen.getByText('Louise Banks')).toBeInTheDocument()
    expect(getParagraph('Directed by Denis Villeneuve')).toBeInTheDocument()
  })

  it('labels series creators', async () => {
    const { cast } = makeDetails()
    renderComponent(
      <CastAndCrew
        cast={cast}
        crew={[
          makeCrew('c1', 'Dan Erickson', CrewRole.CREATOR),
          makeCrew('c2', 'Ben Stiller', CrewRole.CREATOR),
        ]}
      />,
    )

    await screen.findByRole('link', { name: 'Ben Stiller' })
    expect(
      getParagraph('Created by Dan Erickson, Ben Stiller'),
    ).toBeInTheDocument()
  })

  it('renders nothing without cast or crew', () => {
    const { container } = renderComponent(
      <CastAndCrew cast={NO_DETAILS.cast} crew={NO_DETAILS.crew} />,
    )
    expect(container).not.toHaveTextContent('Cast')
    expect(screen.queryByRole('heading')).not.toBeInTheDocument()
  })

  it('leaves out the crew line when only cast exists', async () => {
    renderComponent(
      <CastAndCrew cast={[makeCast('p1', 'Amy Adams')]} crew={[]} />,
    )
    expect(await screen.findByText('Amy Adams')).toBeInTheDocument()
    expect(screen.queryByText(/Directed by|Created by/)).not.toBeInTheDocument()
  })

  it('shows initials for a person with no photo', async () => {
    renderComponent(
      <CastAndCrew cast={[makeCast('p2', 'Jeremy Renner')]} crew={[]} />,
    )
    expect(await screen.findByText('JR')).toBeInTheDocument()
  })

  describe('photo loading', () => {
    // The avatar preloads the photo and only draws it once the load succeeds.
    function stubImageLoad(outcome: 'load' | 'error') {
      class FakeImage {
        onload: (() => void) | null = null
        onerror: (() => void) | null = null
        set src(_value: string) {
          queueMicrotask(() =>
            (outcome === 'load' ? this.onload : this.onerror)?.(),
          )
        }
      }
      vi.stubGlobal('Image', FakeImage)
    }

    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it('shows initials when the photo fails to load', async () => {
      stubImageLoad('error')
      renderComponent(
        <CastAndCrew
          cast={[makeCast('p1', 'Amy Adams', '', 'https://art.test/broken')]}
          crew={[]}
        />,
      )
      expect(await screen.findByText('AA')).toBeInTheDocument()
      expect(document.querySelector('img')).toBeNull()
    })

    it('shows the photo instead of initials once it loads', async () => {
      stubImageLoad('load')
      renderComponent(
        <CastAndCrew
          cast={[makeCast('p1', 'Amy Adams', '', 'https://art.test/p1')]}
          crew={[]}
        />,
      )
      await waitFor(() => expect(document.querySelector('img')).not.toBeNull())
      expect(screen.queryByText('AA')).not.toBeInTheDocument()
    })
  })

  it('links people in the library to Browse and leaves outside people plain', async () => {
    renderComponent(
      <CastAndCrew
        cast={[makeCast('p1', 'Amy Adams'), makeCast('', 'Outside Actor')]}
        crew={[
          makeCrew('p3', 'Denis Villeneuve', CrewRole.DIRECTOR),
          makeCrew('', 'Outside Director', CrewRole.DIRECTOR),
        ]}
      />,
    )

    const links = await screen.findAllByRole('link')
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/browse?person=p1',
      '/browse?person=p3',
    ])
    expect(screen.getByText('Outside Actor')).toBeInTheDocument()
    expect(
      getParagraph('Directed by Denis Villeneuve, Outside Director'),
    ).toBeInTheDocument()
  })

  it('keeps outside cast reachable with the arrow keys', async () => {
    renderComponent(
      <CastAndCrew
        cast={[makeCast('', 'Outside One'), makeCast('', 'Outside Two')]}
        crew={[]}
      />,
    )
    const cards = (await screen.findAllByText(/Outside/)).map(
      (name) => name.closest('[tabindex="0"]') as HTMLElement,
    )
    const [first, second] = cards
    first?.focus()
    fireEvent.keyDown(first as HTMLElement, { key: 'ArrowRight' })
    expect(second).toHaveFocus()
  })

  it('moves focus between cast cards with the arrow keys', async () => {
    renderComponent(
      <CastAndCrew
        cast={[makeCast('p1', 'Amy Adams'), makeCast('p2', 'Jeremy Renner')]}
        crew={[]}
      />,
    )
    const [first, second] = await screen.findAllByRole('link')
    first?.focus()
    fireEvent.keyDown(first as HTMLElement, { key: 'ArrowRight' })
    expect(second).toHaveFocus()
    fireEvent.keyDown(second as HTMLElement, { key: 'ArrowLeft' })
    expect(first).toHaveFocus()
  })
})

describe('initials', () => {
  it('uses the first and last word', () => {
    expect(initials('Daniel Day Lewis')).toBe('DL')
    expect(initials('Zendaya')).toBe('Z')
    expect(initials('  ')).toBe('')
  })
})
