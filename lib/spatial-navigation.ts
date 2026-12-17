export type Direction = 'left' | 'right' | 'up' | 'down'

export function spatialTarget(
  current: HTMLElement,
  candidates: Iterable<HTMLElement>,
  direction: Direction,
): HTMLElement | undefined {
  const from = current.getBoundingClientRect()
  const horizontal = direction === 'left' || direction === 'right'
  const forward = direction === 'right' || direction === 'down'
  let best: HTMLElement | undefined
  let bestScore = Infinity

  for (const candidate of candidates) {
    if (candidate === current || candidate.offsetParent === null) continue
    const to = candidate.getBoundingClientRect()
    const primaryDelta = horizontal
      ? (to.left + to.right - from.left - from.right) / 2
      : (to.top + to.bottom - from.top - from.bottom) / 2
    if ((forward ? primaryDelta : -primaryDelta) <= 1) continue
    const crossGap = horizontal
      ? Math.max(0, from.top - to.bottom, to.top - from.bottom)
      : Math.max(0, from.left - to.right, to.left - from.right)
    const primaryGap = horizontal
      ? Math.max(0, forward ? to.left - from.right : from.left - to.right)
      : Math.max(0, forward ? to.top - from.bottom : from.top - to.bottom)
    const crossDelta = horizontal
      ? Math.abs((to.top + to.bottom - from.top - from.bottom) / 2)
      : Math.abs((to.left + to.right - from.left - from.right) / 2)
    const score = primaryGap + crossGap * 3 + crossDelta * 0.1
    if (score < bestScore) {
      best = candidate
      bestScore = score
    }
  }
  return best
}
