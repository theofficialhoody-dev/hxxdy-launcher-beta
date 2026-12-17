'use client'

import { useEffect, useRef, useState } from 'react'

/**
 * Partial lightening for a logo whose dark parts disappear on dark art. CSS filters can only act on the
 * whole image (`brightness(0) invert(1)` flattens everything), so this lifts the dark ink pixel by pixel
 * and leaves the bright ink untouched.
 *
 * Dark brand colours are ink too: Universal's navy wordmark is not neutral, but on a dark backdrop it is
 * just as invisible as black. Lifting it toward white keeps a hint of its hue and the internal contrast
 * (a globe outline against its landmasses), so the mark stays recognisable instead of becoming a solid
 * silhouette.
 *
 * Only used where the whole-image rule says "not black": an all-black mark is still flattened with the
 * cached CSS filter, which is crisper and needs no work.
 *
 * White ink used to veto this outright, which kept works like the Marvel Studios mark half invisible: its
 * white MARVEL sits on a red plate while the black STUDIOS sat on nothing. The veto now only applies to a
 * PLATE - one huge connected dark region under the white type, where lifting would swallow the letters -
 * so black lettering beside white lettering is still lifted.
 */
const ALPHA_MIN = 24
/** Neutral ink below this luminance gets lifted. */
const DARK_LUMINANCE_MAX = 0.5
/**
 * Brand colour below this luminance gets lifted too. The limit is lower than neutral ink because a red
 * disc (ABC) is readable at ~0.28 while navy (Universal) at ~0.17 is not. Keeping red authored is what
 * makes ABC look like ABC again.
 */
const SATURATED_DARK_MAX = 0.245
/** A mark this colourful is a brand emblem (ABC's red disc), not dark ink: keep all of it authored. */
const BRIGHT_COLOUR_SHARE = 0.6
/** Share of white mixed into a dark pixel: 0.82 leaves a faint hue instead of a flat white blob. */
const LIFT_TOWARD_WHITE = 0.82
/** Bright, unsaturated ink: the mark was drawn to read on a dark background, leave it alone. */
const WHITE_MIN = 184
const WHITE_SAT_MAX = 0.32
const WHITE_SHARE = 0.12
/** A single dark region covering this much of the canvas is a plate behind the artwork, not lettering. */
const PLATE_SHARE = 0.15
/** Working size: a badge renders at ~150 CSS px, so 384 keeps it sharp without a big readback. */
const MAX_PX = 384
const CACHE_LIMIT = 32
const IMAGE_TIMEOUT_MS = 9000

/** src -> recoloured data URL, or `null` when the file needs no change. */
const variants = new Map<string, string | null>()

function remember(src: string, dataUrl: string | null) {
  variants.set(src, dataUrl)
  if (variants.size > CACHE_LIMIT) {
    const oldest = variants.keys().next().value
    if (oldest) variants.delete(oldest)
  }
}

function loadImage(src: string, isActive: () => boolean): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new window.Image()
    image.decoding = 'async'
    const timeout = window.setTimeout(() => {
      image.src = ''
      reject(new Error('logo image load timed out'))
    }, IMAGE_TIMEOUT_MS)
    // Same-origin artwork needs no CORS opt-in; Commons thumbs answer with `Access-Control-Allow-Origin: *`.
    if (/^https?:/i.test(src)) image.crossOrigin = 'anonymous'
    image.onload = () => {
      window.clearTimeout(timeout)
      if (isActive()) resolve(image)
      else reject(new Error('logo processing cancelled'))
    }
    image.onerror = () => {
      window.clearTimeout(timeout)
      reject(new Error('logo failed to load'))
    }
    image.src = src
  })
}

function recolor(image: HTMLImageElement): string | null {
  const naturalW = Math.max(1, image.naturalWidth)
  const naturalH = Math.max(1, image.naturalHeight)
  const scale = Math.min(1, MAX_PX / Math.max(naturalW, naturalH))
  const width = Math.max(1, Math.round(naturalW * scale))
  const height = Math.max(1, Math.round(naturalH * scale))

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.clearRect(0, 0, width, height)
  ctx.drawImage(image, 0, 0, width, height)

  let pixels: ImageData
  try {
    pixels = ctx.getImageData(0, 0, width, height)
  } catch {
    // Tainted canvas (no CORS): keep the artwork as authored rather than guessing.
    return null
  }

  const data = pixels.data
  const dark = new Uint8Array(width * height)
  let opaque = 0
  let whiteInk = 0
  let darkCount = 0
  let brightColour = 0
  for (let offset = 0; offset < data.length; offset += 4) {
    if (data[offset + 3] <= ALPHA_MIN) continue
    opaque++
    const r = data[offset]
    const g = data[offset + 1]
    const b = data[offset + 2]
    const high = r > g ? (r > b ? r : b) : g > b ? g : b
    const low = r < g ? (r < b ? r : b) : g < b ? g : b
    const saturation = high === 0 ? 0 : (high - low) / high
    if (high >= WHITE_MIN && saturation <= WHITE_SAT_MAX) {
      whiteInk++
      continue
    }
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255
    const chroma = (high - low) / 255
    if (chroma > 0.18 && luminance >= SATURATED_DARK_MAX) brightColour++
    // A saturated brand colour is only lifted when it is very dark; a red emblem stays authored.
    const limit = chroma > 0.18 ? SATURATED_DARK_MAX : DARK_LUMINANCE_MAX
    if (luminance < limit) {
      dark[offset / 4] = 1
      darkCount++
    }
  }

  if (opaque === 0 || darkCount === 0) return null
  // Mostly readable colour already: do not lighten its dark edges into a pale fringe. ABC's red disc
  // stays exactly as authored, while Universal's all-navy mark has no bright colour and is lifted.
  if (brightColour / opaque >= BRIGHT_COLOUR_SHARE) return null
  if (whiteInk / opaque >= WHITE_SHARE && largestRegion(dark, width, height) / (width * height) >= PLATE_SHARE) {
    // White type over a big black plate (Bad Robot): lifting the plate would blank the mark.
    return null
  }

  for (let pixel = 0; pixel < dark.length; pixel++) {
    if (!dark[pixel]) continue
    const offset = pixel * 4
    // Move each channel toward white instead of replacing it, so the mark keeps its hue and its shading.
    data[offset] += (255 - data[offset]) * LIFT_TOWARD_WHITE
    data[offset + 1] += (255 - data[offset + 1]) * LIFT_TOWARD_WHITE
    data[offset + 2] += (255 - data[offset + 2]) * LIFT_TOWARD_WHITE
  }

  ctx.putImageData(pixels, 0, 0)
  return canvas.toDataURL('image/png')
}

/** Pixels in the biggest 4-connected dark blob: a plate, as opposed to letters or a wordmark. */
function largestRegion(dark: Uint8Array, width: number, height: number): number {
  const seen = new Uint8Array(dark.length)
  const stack: number[] = []
  let largest = 0
  for (let start = 0; start < dark.length; start++) {
    if (!dark[start] || seen[start]) continue
    seen[start] = 1
    stack.push(start)
    let size = 0
    while (stack.length) {
      const pixel = stack.pop()!
      size++
      const x = pixel % width
      const y = (pixel - x) / width
      if (x > 0 && dark[pixel - 1] && !seen[pixel - 1]) {
        seen[pixel - 1] = 1
        stack.push(pixel - 1)
      }
      if (x < width - 1 && dark[pixel + 1] && !seen[pixel + 1]) {
        seen[pixel + 1] = 1
        stack.push(pixel + 1)
      }
      if (y > 0 && dark[pixel - width] && !seen[pixel - width]) {
        seen[pixel - width] = 1
        stack.push(pixel - width)
      }
      if (y < height - 1 && dark[pixel + width] && !seen[pixel + width]) {
        seen[pixel + width] = 1
        stack.push(pixel + width)
      }
    }
    if (size > largest) largest = size
  }
  return largest
}

async function whiten(src: string, isActive: () => boolean): Promise<string | null> {
  try {
    const image = await loadImage(src, isActive)
    return isActive() ? recolor(image) : null
  } catch {
    return null
  }
}

/**
 * Serialised and delayed: a shelf mount asks for several marks at once, and each job is a decode plus a
 * `getImageData` readback, so they must not land on the frame the row arrives on.
 */
let chain: Promise<unknown> = Promise.resolve()
function schedule(task: () => Promise<void>) {
  chain = chain
    .then(() => new Promise((resolve) => setTimeout(resolve, 80)))
    .then(task, task)
    .catch(() => undefined)
}

type WhitenedLogoState = { url: string | null; logo: string | null; ready: boolean }

/** Recoloured URL for a logo and whether its pixel treatment has settled. */
export function useWhitenedLogo(src?: string | null): { logo: string | null; ready: boolean } {
  const activeUrlRef = useRef(src ?? null)
  activeUrlRef.current = src ?? null
  const [result, setResult] = useState<WhitenedLogoState>(() => {
    if (!src) return { url: null, logo: null, ready: true }
    return variants.has(src)
      ? { url: src, logo: variants.get(src) ?? null, ready: true }
      : { url: src, logo: null, ready: false }
  })

  useEffect(() => {
    if (!src) {
      setResult({ url: null, logo: null, ready: true })
      return
    }
    if (variants.has(src)) {
      setResult({ url: src, logo: variants.get(src) ?? null, ready: true })
      return
    }
    let cancelled = false
    setResult({ url: src, logo: null, ready: false })
    const isActive = () => !cancelled && activeUrlRef.current === src
    schedule(async () => {
      const next = await whiten(src, isActive)
      if (!isActive()) return
      remember(src, next)
      setResult({ url: src, logo: next, ready: true })
    })
    return () => {
      cancelled = true
    }
  }, [src])

  if (result.url !== (src ?? null)) {
    return { logo: null, ready: !src }
  }
  return { logo: result.logo, ready: result.ready }
}
