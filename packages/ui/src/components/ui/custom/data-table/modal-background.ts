// Shared by every open full view, so two stacked views put the page back the
// same way whichever one closes first, or when both unmount together.
let lockCount = 0
let savedOverflow = ''
const inertHolds = new Map<HTMLElement, number>()

function holdInert(element: HTMLElement): boolean {
  const count = inertHolds.get(element)
  if (count !== undefined) {
    inertHolds.set(element, count + 1)
    return true
  }
  // Something else made it inert, so leave it to that owner.
  if (element.inert) return false
  element.inert = true
  inertHolds.set(element, 1)
  return true
}

function releaseInert(element: HTMLElement) {
  const count = inertHolds.get(element) ?? 0
  if (count > 1) {
    inertHolds.set(element, count - 1)
    return
  }
  inertHolds.delete(element)
  element.inert = false
}

// Everything outside the view, except live regions such as the toast list and
// the ancestors that hold them, so announcements and their buttons still work.
function elementsBehind(container: HTMLElement): HTMLElement[] {
  const keep = new Set<Element>([
    container,
    ...document.body.querySelectorAll('[aria-live]'),
  ])
  const keepAncestors = new Set<Element>()
  for (const element of keep) {
    for (
      let parent = element.parentElement;
      parent && parent !== document.body;
      parent = parent.parentElement
    ) {
      keepAncestors.add(parent)
    }
  }
  const behind: HTMLElement[] = []
  const visit = (parent: Element) => {
    for (const child of parent.children) {
      if (keep.has(child)) continue
      if (keepAncestors.has(child)) visit(child)
      else if (child instanceof HTMLElement) behind.push(child)
    }
  }
  visit(document.body)
  return behind
}

/**
 * Locks page scrolling and hides the page behind the view from assistive tech
 * and the Tab key. Popups opened later portal into new body children, so they
 * stay reachable. Returns the function that undoes it.
 */
export function lockPageBehind(container: HTMLElement): () => void {
  if (lockCount === 0) {
    savedOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
  }
  lockCount += 1
  const held = elementsBehind(container).filter(holdInert)
  return () => {
    for (const element of held) releaseInert(element)
    lockCount -= 1
    if (lockCount === 0) document.body.style.overflow = savedOverflow
  }
}
