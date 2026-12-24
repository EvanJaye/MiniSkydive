export interface Point {
  x: number
  y: number
}

export interface Size {
  width: number
  height: number
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** Bottom-centre default position, matching FloatingBarPlacement.defaultOrigin. */
export function defaultCompanionOrigin(size: Size, visible: Rect): Point {
  return {
    x: visible.x + (visible.width - size.width) / 2,
    y: visible.y + visible.height - size.height - 18,
  }
}

/** Clamp an origin so a window of `size` stays inside `visible`. */
export function clampCompanionOrigin(origin: Point, size: Size, visible: Rect): Point {
  const maxX = Math.max(visible.x, visible.x + visible.width - size.width)
  const maxY = Math.max(visible.y, visible.y + visible.height - size.height)
  return {
    x: Math.min(Math.max(origin.x, visible.x), maxX),
    y: Math.min(Math.max(origin.y, visible.y), maxY),
  }
}

function intersectionArea(a: Rect, b: Rect): number {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  if (right <= x || bottom <= y) return 0
  return (right - x) * (bottom - y)
}

function gapSquared(a: Rect, b: Rect): number {
  const dx = Math.max(0, Math.max(a.x - (b.x + b.width), b.x - (a.x + a.width)))
  const dy = Math.max(0, Math.max(a.y - (b.y + b.height), b.y - (a.y + a.height)))
  return dx * dx + dy * dy
}

/**
 * The visible frame that should host a window: the screen it overlaps most,
 * or the nearest screen when it is completely off-screen.
 */
export function hostingVisibleFrame(frame: Rect, visibleFrames: readonly Rect[]): Rect | null {
  if (visibleFrames.length === 0) return null
  let best = visibleFrames[0]
  let bestOverlap = 0
  for (const visible of visibleFrames) {
    const overlap = intersectionArea(frame, visible)
    if (overlap > bestOverlap) {
      best = visible
      bestOverlap = overlap
    }
  }
  if (bestOverlap > 0) return best
  for (const visible of visibleFrames) {
    if (gapSquared(frame, visible) < gapSquared(frame, best)) best = visible
  }
  return best
}

export interface CompanionBounds {
  x: number
  y: number
  width: number
  height: number
}

/** Re-clamp a moved companion window into the display it overlaps most. */
export function clampCompanionBounds(
  bounds: CompanionBounds,
  visibleFrames: readonly Rect[],
): Point | null {
  const host = hostingVisibleFrame(bounds, visibleFrames)
  if (!host) return null
  const origin = clampCompanionOrigin(
    { x: bounds.x, y: bounds.y },
    { width: bounds.width, height: bounds.height },
    host,
  )
  if (origin.x === bounds.x && origin.y === bounds.y) return null
  return origin
}
