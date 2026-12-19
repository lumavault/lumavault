import * as React from 'react'
import { cn } from '@lumavault/ui/lib/utils'
import { usePrefersReducedMotion } from '#/lib/motion'
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react'

// Share of the visible row one arrow click scrolls, leaving a card of overlap for context.
const PAGE_FRACTION = 0.85

interface MediaRowProps {
  title: string
  children: React.ReactNode
}

function useScrollEdges(ref: React.RefObject<HTMLElement | null>) {
  const [edges, setEdges] = React.useState({ start: true, end: true })

  React.useEffect(() => {
    const element = ref.current
    if (!element) {
      return
    }
    const update = () => {
      const max = element.scrollWidth - element.clientWidth
      setEdges({
        start: element.scrollLeft <= 1,
        end: element.scrollLeft >= max - 1,
      })
    }
    update()
    element.addEventListener('scroll', update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => {
      element.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [ref])

  return edges
}

// Left and Right move focus between cards and bring the newly focused card into view.
// A card without a link or button can opt in with tabindex 0.
function moveFocus(event: React.KeyboardEvent<HTMLUListElement>) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
    return
  }
  const current = (event.target as HTMLElement).closest('li')
  const next =
    event.key === 'ArrowRight'
      ? current?.nextElementSibling
      : current?.previousElementSibling
  const target = next?.querySelector<HTMLElement>('a, button, [tabindex="0"]')
  if (target) {
    event.preventDefault()
    target.focus({ preventScroll: true })
    // jsdom has no scrollIntoView.
    target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }
}

function ScrollButton({
  direction,
  onClick,
}: {
  direction: 'left' | 'right'
  onClick: () => void
}) {
  const Icon = direction === 'left' ? ChevronLeftIcon : ChevronRightIcon
  return (
    // Mouse-only shortcut: keyboard users move with Tab and the arrow keys instead.
    <button
      type="button"
      tabIndex={-1}
      aria-hidden
      onClick={onClick}
      className={cn(
        'absolute inset-y-2 z-10 hidden w-10 items-center justify-center text-foreground opacity-0 transition-opacity group-hover/row:opacity-100 pointer-fine:flex sm:w-12 motion-reduce:transition-none',
        direction === 'left'
          ? 'left-0 bg-linear-to-r from-background to-transparent'
          : 'right-0 bg-linear-to-l from-background to-transparent',
      )}
    >
      <Icon className="size-7" />
    </button>
  )
}

// A titled, horizontally scrolling row of cards that works with mouse, trackpad, touch, and keyboard.
export function MediaRow({ title, children }: MediaRowProps) {
  const headingId = React.useId()
  const scrollerRef = React.useRef<HTMLUListElement>(null)
  const edges = useScrollEdges(scrollerRef)
  const reducedMotion = usePrefersReducedMotion()

  const scrollPage = (direction: 1 | -1) => {
    const element = scrollerRef.current
    if (!element) {
      return
    }
    element.scrollBy({
      left: direction * element.clientWidth * PAGE_FRACTION,
      behavior: reducedMotion ? 'auto' : 'smooth',
    })
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1">
      <h2 id={headingId} className="px-4 text-row sm:px-8 lg:px-12">
        {title}
      </h2>
      <div className="group/row relative">
        {edges.start ? null : (
          <ScrollButton direction="left" onClick={() => scrollPage(-1)} />
        )}
        <ul
          ref={scrollerRef}
          onKeyDown={moveFocus}
          className="flex scroll-px-4 scrollbar-none snap-x snap-mandatory gap-2 overflow-x-auto overscroll-x-contain px-4 py-2 sm:scroll-px-8 sm:gap-3 sm:px-8 lg:scroll-px-12 lg:px-12"
        >
          {React.Children.map(children, (child) => (
            <li className="shrink-0 snap-start">{child}</li>
          ))}
        </ul>
        {edges.end ? null : (
          <ScrollButton direction="right" onClick={() => scrollPage(1)} />
        )}
      </div>
    </section>
  )
}
