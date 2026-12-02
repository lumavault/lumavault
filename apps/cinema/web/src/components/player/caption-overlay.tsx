import * as React from 'react'
import { cn } from '@lumavault/ui/lib/utils'

import type { CueNode, SubtitleCue } from './webvtt'

interface CaptionOverlayProps {
  cues: readonly SubtitleCue[]
  controlsVisible: boolean
}

function renderCueNodes(nodes: readonly CueNode[]): React.ReactNode {
  return nodes.map((node, index) => {
    if (node.type === 'text') {
      return <React.Fragment key={index}>{node.text}</React.Fragment>
    }
    if (node.type === 'br') {
      return <br key={index} />
    }
    const Tag = node.tag
    return <Tag key={index}>{renderCueNodes(node.children)}</Tag>
  })
}

// Draws active WebVTT cues above the control bar and slides lower when controls fade out.
export function CaptionOverlay({ cues, controlsVisible }: CaptionOverlayProps) {
  if (cues.length === 0) {
    return null
  }

  return (
    <div
      data-testid="subtitle-overlay"
      data-controls-visible={controlsVisible}
      aria-live="off"
      className={cn(
        'pointer-events-none absolute inset-x-0 flex flex-col items-center gap-1.5 px-8 text-center transition-[bottom] duration-300',
        controlsVisible ? 'bottom-28' : 'bottom-8',
      )}
    >
      {cues.map((cue, index) => (
        <p
          key={`${cue.start}-${cue.end}-${index}`}
          className="max-w-3xl rounded bg-black/75 px-3 py-1 text-lg leading-snug font-medium text-white shadow-sm [text-shadow:0_1px_3px_rgb(0_0_0/0.9)] sm:text-2xl"
        >
          {renderCueNodes(cue.nodes)}
        </p>
      ))}
    </div>
  )
}
