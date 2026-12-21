import * as React from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '#components/ui/popover'
import { cn } from '#lib/utils'

// Whether the text overflows its line, checked after every render and whenever the line resizes.
// It reads the node from a plain ref, since the element swaps between a span and a button.
function useCutOff(ref: React.RefObject<HTMLElement | null>): boolean {
  const [cutOff, setCutOff] = React.useState(false)
  React.useLayoutEffect(() => {
    const node = ref.current
    if (!node) {
      return
    }
    const check = () => setCutOff(node.scrollWidth > node.clientWidth)
    check()
    const observer = new ResizeObserver(check)
    observer.observe(node)
    return () => observer.disconnect()
  })
  return cutOff
}

// The popover is portaled out of the line, so it copies the line's text style to look the same.
function textStyleOf(node: HTMLElement | null): React.CSSProperties {
  if (!node) {
    return {}
  }
  const style = getComputedStyle(node)
  return {
    color: style.color,
    font: style.font,
    letterSpacing: style.letterSpacing,
    fontVariantNumeric: style.fontVariantNumeric,
  }
}

// Clips the popover to the line's own box, so on open it grows out of the line.
const GROW_FROM_LINE =
  '[clip-path:inset(0_round_var(--radius-md))] transition-[clip-path] duration-200 ease-out data-starting-style:[clip-path:inset(0_calc(100%_-_var(--anchor-width))_calc(100%_-_var(--anchor-height))_0_round_var(--radius-md))] data-ending-style:[clip-path:inset(0_calc(100%_-_var(--anchor-width))_calc(100%_-_var(--anchor-height))_0_round_var(--radius-md))] motion-reduce:transition-none'

interface TruncatedTextProps {
  children: string
  className?: string
}

/**
 * One line of text that ends in an ellipsis when it does not fit. Only then it turns into a
 * button: hovering shows a rounded box behind the text, and pressing it grows that box into a
 * popover over the line with the whole text, so nothing around it moves. It renders a button, so
 * never place it inside a link or another button.
 */
function TruncatedText({ children, className }: TruncatedTextProps) {
  const ref = React.useRef<HTMLElement>(null)
  // A callback ref takes both the span and the button.
  const setRef = React.useCallback((node: HTMLElement | null) => {
    ref.current = node
  }, [])
  const cutOff = useCutOff(ref)
  const [textStyle, setTextStyle] = React.useState<React.CSSProperties>({})
  const lineClass = cn('block min-w-0 truncate', className)
  if (!cutOff) {
    return (
      <span ref={setRef} className={lineClass}>
        {children}
      </span>
    )
  }
  return (
    <Popover
      onOpenChange={(open) => {
        if (open) {
          setTextStyle(textStyleOf(ref.current))
        }
      }}
    >
      <PopoverTrigger
        ref={setRef}
        // The negative margin and matching padding draw the box around the text without moving it. The
        // max width keeps a block button from growing to its full text, as buttons do outside flex rows.
        className={cn(
          lineClass,
          '-m-1 max-w-[calc(100%+0.5rem)] cursor-pointer rounded-md p-1 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-muted',
        )}
      >
        {children}
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        // Lays the popover over the line, with its text where the line's text was.
        sideOffset={({ anchor }) => -anchor.height}
        style={textStyle}
        className={cn(
          'w-max max-w-sm min-w-(--anchor-width) gap-0 rounded-md bg-muted p-1 break-words whitespace-normal data-closed:animate-none data-open:animate-none',
          GROW_FROM_LINE,
        )}
      >
        {children}
      </PopoverContent>
    </Popover>
  )
}

export { TruncatedText }
