import type * as React from 'react'
import type { PlayableRef } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Link } from '@tanstack/react-router'

export type PlayTarget = PlayableRef['target']

type PlayLinkProps = { playable: PlayTarget } & Omit<
  React.ComponentPropsWithoutRef<'a'>,
  'href' | 'target'
>

// The one way to link into the player, so every page builds the same watch URLs.
export function PlayLink({ playable, ...props }: PlayLinkProps) {
  switch (playable.case) {
    case 'movieId':
      return (
        <Link
          to="/watch/movie/$movieId"
          params={{ movieId: playable.value }}
          {...props}
        />
      )
    case 'episodeId':
      return (
        <Link
          to="/watch/episode/$episodeId"
          params={{ episodeId: playable.value }}
          {...props}
        />
      )
    default:
      return null
  }
}
