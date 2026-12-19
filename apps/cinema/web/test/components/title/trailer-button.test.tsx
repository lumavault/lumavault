import { create } from '@bufbuild/protobuf'
import { TrailerSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { TrailerButton } from '#/components/title/trailer-button'
import { renderComponent } from '#test/support/render-component'
import { describe, expect, it } from 'vitest'

const trailers = [
  create(TrailerSchema, { youtubeKey: 'first1', name: 'Official Trailer' }),
  create(TrailerSchema, { youtubeKey: 'second2', name: 'Teaser' }),
]

describe('TrailerButton', () => {
  it('shows nothing without a trailer', async () => {
    renderComponent(
      <>
        <span>page</span>
        <TrailerButton trailers={[]} />
      </>,
    )
    await screen.findByText('page')
    expect(screen.queryByRole('button', { name: 'Trailer' })).toBeNull()
  })

  it('creates no frame until pressed, then plays the first trailer', async () => {
    renderComponent(<TrailerButton trailers={trailers} />)
    expect(document.querySelector('iframe')).toBeNull()

    fireEvent.click(await screen.findByRole('button', { name: 'Trailer' }))

    const frame = await screen.findByTitle('Official Trailer')
    const src = frame.getAttribute('src') ?? ''
    expect(src).toBe('https://www.youtube-nocookie.com/embed/first1?autoplay=1')
    expect(frame.getAttribute('referrerpolicy')).toBeNull()
    expect(
      screen.getByRole('link', { name: /Watch on YouTube/ }),
    ).toHaveAttribute('href', 'https://www.youtube.com/watch?v=first1')
  })

  it('removes the player when closed', async () => {
    renderComponent(<TrailerButton trailers={trailers} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Trailer' }))
    await screen.findByTitle('Official Trailer')

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    await waitFor(() => expect(document.querySelector('iframe')).toBeNull())
  })
})
