import * as React from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '#components/ui/popover'
import { cn } from '#lib/utils'

// Sets whether the text overflows its box, across or down, measured after every render and whenever it resizes.
// It reads the node from a plain ref, and element names the kind of element on screen, so the
// observer is only replaced when the span and the button swap.
function useCutOff(
  ref: React.RefObject<HTMLElement | null>,
  element: 'span' | 'button',
  setCutOff: (cutOff: boolean) => void,
) {
  const check = React.useCallback(() => {
    const node = ref.current
    if (node) {
      setCutOff(
        node.scrollWidth > node.clientWidth ||
          node.scrollHeight > node.clientHeight,
      )
    }
  }, [ref, setCutOff])
  React.useLayoutEffect(check)
  React.useEffect(() => {
    const node = ref.current
    if (!node) {
      return
    }
    const observer = new ResizeObserver(check)
    observer.observe(node)
    return () => observer.disconnect()
  }, [ref, check, element])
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
    textWrap: style.getPropertyValue(
      'text-wrap',
    ) as React.CSSProperties['textWrap'],
  }
}

// Clips the popover to the line's own box, so on open it grows out of the line. Once open, the clip
// reaches past the popover so its shadow shows.
const GROW_FROM_LINE =
  '[clip-path:inset(-2rem_round_var(--radius-md))] transition-[clip-path] duration-200 ease-out data-starting-style:[clip-path:inset(0_calc(100%_-_var(--anchor-width))_calc(100%_-_var(--anchor-height))_0_round_var(--radius-md))] data-ending-style:[clip-path:inset(0_calc(100%_-_var(--anchor-width))_calc(100%_-_var(--anchor-height))_0_round_var(--radius-md))] motion-reduce:transition-none'

interface TruncatedTextProps {
  children: React.ReactNode
  className?: string
  // Clamps the text to this many lines instead of one.
  lines?: number
}

/**
 * Text that ends in an ellipsis when it does not fit its line, or its lines when lines is set. Only
 * then it turns into a button: hovering shows a rounded box behind the text, and pressing it grows
 * that box into a frosted popover over the text with all of it, so nothing around it moves. It renders a button, so
 * never place it inside a link or another button.
 */
function TruncatedText({ children, className, lines }: TruncatedTextProps) {
  const ref = React.useRef<HTMLElement>(null)
  // A callback ref takes both the span and the button.
  const setRef = React.useCallback((node: HTMLElement | null) => {
    ref.current = node
  }, [])
  const [open, setOpen] = React.useState(false)
  const [cutOff, setCutOff] = React.useState(false)
  // An open popover stays until it is closed, even if new text now fits the line.
  const element = cutOff || open ? 'button' : 'span'
  useCutOff(ref, element, setCutOff)
  const [textStyle, setTextStyle] = React.useState<React.CSSProperties>({})
  const lineClass = cn(
    'block min-w-0',
    lines ? 'overflow-hidden' : 'truncate',
    className,
  )
  const clampStyle: React.CSSProperties | undefined = lines
    ? {
        display: '-webkit-box',
        WebkitBoxOrient: 'vertical',
        WebkitLineClamp: lines,
      }
    : undefined
  if (element === 'span') {
    return (
      <span ref={setRef} className={lineClass} style={clampStyle}>
        {children}
      </span>
    )
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setTextStyle(textStyleOf(ref.current))
        }
        setOpen(next)
      }}
    >
      <PopoverTrigger
        ref={setRef}
        // The negative margin and matching padding draw the box around the text without moving it. The
        // max width keeps a block button from growing to its full text, as buttons do outside flex rows.
        // While open it hides, so the frosted popover does not blur a second copy of the text.
        style={clampStyle}
        className={cn(
          lineClass,
          '-m-1 max-w-[calc(100%+0.5rem)] cursor-pointer rounded-md p-1 text-left outline-none transition-opacity duration-200 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring data-popup-open:opacity-0',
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
          'w-max max-w-sm min-w-(--anchor-width) gap-0 rounded-md bg-popover/70 p-1 shadow-lg ring-1 ring-foreground/10 backdrop-blur-xl break-words whitespace-normal data-closed:animate-none! data-open:animate-none!',
          GROW_FROM_LINE,
        )}
      >
        {children}
      </PopoverContent>
    </Popover>
  )
}

export { TruncatedText }
