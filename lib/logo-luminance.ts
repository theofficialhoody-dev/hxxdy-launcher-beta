'use client'

import { useEffect, useState } from 'react'

/**
 * Some title wordmarks are too dark to read on the launcher's dark backdrops - pure black, but also a
 * dark navy or another dark brand colour. Those are flattened to soft white. Everything else, including
 * a colourful logo whose artwork happens to be dark overall (Spider-Man), is left exactly as authored.
 *
 * Deciding it costs one canvas probe per URL (a synchronous GPU->CPU `getImageData` readback of a
 * just-decoded image), so the verdict is kept in memory for the session and in `localStorage` across
 * launches. The hero and the shelf cards share this one cache: a known wordmark never probes again.
 *
 * The verdict is the mean brightness of the ink, not a first-pixel veto, but meaningful vibrant colour
 * (>= 8% of visible ink) always wins: a colourful wordmark inside a thick dark outline or baked
 * drop shadow keeps 100% of its authored artwork instead of being flattened to white.
 */
// v8: vibrant colour preserves authored artwork even inside a thick dark border.
const VERDICTS_KEY = 'launcher.logo.luminance.v8'
/** Older verdict files judge other rules and must not survive. */
const LEGACY_VERDICTS_KEYS = [
  'launcher.logo.luminance.v1',
  'launcher.logo.luminance.v2',
  'launcher.logo.luminance.v3',
  'launcher.logo.luminance.v4',
  'launcher.logo.luminance.v5',
  'launcher.logo.luminance.v6',
  'launcher.logo.luminance.v7',
]
const VERDICTS_LIMIT = 300
/** Probe canvas width in px: wide enough that thin strokes survive the downscale. */
const PROBE_PX = 192
const PROBEABLE = /^https?:\/\//i

/** Pixels at or below this alpha are edge noise, not ink. */
const ALPHA_MIN = 20
/** Knockout white ink: already legible on dark art, so it is neither flattened nor counted as dark. */
const WHITE_MIN = 0.72
/** Even a little white ink means the mark was drawn to read on a dark plate, so leave it alone. */
const WHITE_SHARE = 0.12
/** Vibrant pixels: authored colour that must survive even when surrounded by a dark border. */
const VIBRANT_CHROMA = 0.22
const VIBRANT_SATURATION = 0.35
const VIBRANT_LUMINANCE_MIN = 0.14
const VIBRANT_SHARE = 0.08
/** Mean luminance below which a truly colourless mark would disappear on dark art. */
const DARK_MAX_LUMINANCE = 0.30
const PROBE_TIMEOUT_MS = 9000

const verdicts = new Map<string, boolean>()
/** URLs a probe could not read (tainted canvas, 404): never retried in this session. */
const unreadable = new Set<string>()
const inflight = new Map<string, Promise<boolean | null>>()
let stored: Record<string, boolean> | null = null
let canvas: HTMLCanvasElement | null = null

function storedVerdicts(): Record<string, boolean> {
  if (stored) return stored
  try {
    for (const legacy of LEGACY_VERDICTS_KEYS) window.localStorage.removeItem(legacy)
    const parsed: unknown = JSON.parse(window.localStorage.getItem(VERDICTS_KEY) ?? '{}')
    stored = parsed && typeof parsed === 'object' ? { ...(parsed as Record<string, boolean>) } : {}
  } catch {
    // No storage (or a JSON blob from an older build): probe and rewrite it.
    stored = {}
  }
  return stored
}

/** Memory first, then the persisted map. Never probes: that is only worth doing once per URL. */
function cachedLogoIsDark(src: string): boolean {
  return verdicts.get(src) ?? false
}

function remember(src: string, black: boolean) {
  verdicts.set(src, black)
  const store = storedVerdicts()
  store[src] = black
  const keys = Object.keys(store)
  if (keys.length > VERDICTS_LIMIT) {
    // Insertion-ordered, so the oldest wordmarks go first and the set stays bounded.
    for (const key of keys.slice(0, keys.length - VERDICTS_LIMIT)) delete store[key]
  }
  try {
    window.localStorage.setItem(VERDICTS_KEY, JSON.stringify(store))
  } catch {
    // Full or unavailable storage: the in-memory verdict still holds for this session.
  }
}

/**
 * Enclosed knockout/cutout topology: a solid or mostly-solid badge whose negative space is fully
 * enclosed by opaque ink. Such a mark is already a shaped plate, so flattening it to white would
 * erase the cutout interior. Runs on the pixels from the caller's existing getImageData pass.
 */
export function hasEnclosedCutoutTopology(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  alphaThreshold: number,
): boolean {
  if (width <= 0 || height <= 0 || data.length < width * height * 4) return false
  const total = width * height
  const opaque = new Uint8Array(total)
  let minX = width
  let maxX = -1
  let minY = height
  let maxY = -1
  let opaquePixels = 0

  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      if (data[(row + x) * 4 + 3] > alphaThreshold) {
        opaque[row + x] = 1
        opaquePixels++
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (opaquePixels === 0 || maxX < minX || maxY < minY) return false

  const bboxW = maxX - minX + 1
  const bboxH = maxY - minY + 1
  const bboxArea = bboxW * bboxH
  const fillRatio = opaquePixels / bboxArea
  if (fillRatio < 0.42) return false

  const firstX = new Int32Array(bboxH).fill(-1)
  const lastX = new Int32Array(bboxH).fill(-1)
  const firstY = new Int32Array(bboxW).fill(-1)
  const lastY = new Int32Array(bboxW).fill(-1)
  for (let y = minY; y <= maxY; y++) {
    const row = y * width
    const ri = y - minY
    for (let x = minX; x <= maxX; x++) {
      if (!opaque[row + x]) continue
      if (firstX[ri] === -1) firstX[ri] = x
      lastX[ri] = x
      const ci = x - minX
      if (firstY[ci] === -1) firstY[ci] = y
      lastY[ci] = y
    }
  }

  // A transparent pixel counts only when its row has opaque ink on both sides and its column has
  // opaque ink above and below. Outer corner rounding of circles/pills fails one of those checks.
  let interiorTransparent = 0
  for (let y = minY; y <= maxY; y++) {
    const ri = y - minY
    if (firstX[ri] === -1) continue
    const row = y * width
    for (let x = minX; x <= maxX; x++) {
      const idx = row + x
      if (opaque[idx]) continue
      const ci = x - minX
      if (firstY[ci] === -1) continue
      if (x > firstX[ri] && x < lastX[ri] && y > firstY[ci] && y < lastY[ci]) {
        interiorTransparent++
      }
    }
  }
  const interiorHoleRatio = bboxArea > 0 ? interiorTransparent / bboxArea : 0

  let interiorReentries = 0
  const scanRow = (y: number): number => {
    let seenOpaque = false
    let inGap = false
    let reentries = 0
    const row = y * width
    for (let x = minX; x <= maxX; x++) {
      if (opaque[row + x]) {
        if (inGap) {
          reentries++
          inGap = false
        }
        seenOpaque = true
      } else if (seenOpaque) {
        inGap = true
      }
    }
    return reentries
  }
  const scanColumn = (x: number): number => {
    let seenOpaque = false
    let inGap = false
    let reentries = 0
    for (let y = minY; y <= maxY; y++) {
      if (opaque[y * width + x]) {
        if (inGap) {
          reentries++
          inGap = false
        }
        seenOpaque = true
      } else if (seenOpaque) {
        inGap = true
      }
    }
    return reentries
  }
  for (const position of [0.3, 0.4, 0.5, 0.6, 0.7]) {
    const y = minY + Math.round((bboxH - 1) * position)
    const x = minX + Math.round((bboxW - 1) * position)
    interiorReentries += scanRow(y)
    interiorReentries += scanColumn(x)
  }

  return fillRatio >= 0.42 && (interiorHoleRatio >= 0.06 || interiorReentries >= 3)
}

/**
 * `true` for a wordmark whose ink is too dark to read on the launcher's art: pure black, all-dark
 * monochrome, or a mostly dark saturated colour such as navy. A bright/white accent or a colourful,
 * brighter logo - a red web, a gold edge - settles it as `false`, so authored artwork stays authored.
 * `null` means the pixels could not be read (CORS), so the caller keeps the logo as authored instead
 * of guessing.
 */
function measure(img: HTMLImageElement): boolean | null {
  try {
    canvas ??= document.createElement('canvas')
    const c = canvas
    const naturalW = Math.max(1, img.naturalWidth)
    const naturalH = Math.max(1, img.naturalHeight)
    const scale = Math.min(PROBE_PX / naturalW, PROBE_PX / naturalH, 1)
    c.width = Math.max(1, Math.round(naturalW * scale))
    c.height = Math.max(1, Math.round(naturalH * scale))
    const ctx = c.getContext('2d', { willReadFrequently: true })
    if (!ctx) return null
    ctx.clearRect(0, 0, c.width, c.height)
    ctx.drawImage(img, 0, 0, c.width, c.height)
    const d = ctx.getImageData(0, 0, c.width, c.height).data
    let opaque = 0
    let white = 0
    let vibrant = 0
    let luminanceSum = 0
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] <= ALPHA_MIN) continue
      opaque++
      const r = d[i]
      const g = d[i + 1]
      const b = d[i + 2]
      const high = r > g ? (r > b ? r : b) : g > b ? g : b
      const low = r < g ? (r < b ? r : b) : g < b ? g : b
      const value = high / 255
      const saturation = high === 0 ? 0 : (high - low) / high
      const chroma = (high - low) / 255
      const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255
      luminanceSum += luminance
      // Knockout white type is already visible and must not be turned into a white block.
      if (value >= WHITE_MIN && saturation < 0.32) white++
      // Authored vibrant colour - even a small share inside a thick black outline - stays untouched.
      if (
        luminance >= VIBRANT_LUMINANCE_MIN &&
        (chroma > VIBRANT_CHROMA || saturation > VIBRANT_SATURATION)
      ) {
        vibrant++
      }
    }
    if (opaque === 0) return false
    // A vibrant wordmark (Spider-Man red/gold, Superman blue/gold) keeps 100% of its authored colours and
    // natural dark border, however much of the image is outline or baked-in shadow.
    if (vibrant / opaque >= VIBRANT_SHARE) return false
    // White type on a black plate (Bad Robot) is already legible: inverting it would swap the plate for a
    // white block and swallow the letters. Only artwork with no meaningful white ink is flattened.
    if (white / opaque >= WHITE_SHARE) return false
    // A dark badge with an enclosed cutout is a shaped plate, not dark ink to flatten: inverting it
    // would fill the negative space and swallow the lettering.
    if (hasEnclosedCutoutTopology(d, c.width, c.height, ALPHA_MIN)) return false
    // Mean, not a per-pixel veto: a dark navy wordmark is just as unreadable as black and must be lifted.
    return luminanceSum / opaque < DARK_MAX_LUMINANCE
  } catch {
    // tainted canvas (no CORS): leave the logo as is and stop retrying it this session
    return null
  }
}

/** Offscreen probe for a logo the page has not loaded yet (or draws through a mask). */
function probeSrc(src: string): Promise<boolean | null> {
  if (!PROBEABLE.test(src)) {
    unreadable.add(src)
    return Promise.resolve(null)
  }
  const pending = inflight.get(src)
  if (pending) return pending
  const probe = new Promise<boolean | null>((resolve) => {
    const image = new window.Image()
    image.decoding = 'async'
    const timeout = window.setTimeout(() => {
      image.src = ''
      unreadable.add(src)
      resolve(null)
    }, PROBE_TIMEOUT_MS)
    // The artwork pipeline answers with `Access-Control-Allow-Origin: *` (metahub and TMDB alike), so
    // the pixels stay readable; a failure resolves `null` and never persists a wrong verdict.
    image.crossOrigin = 'anonymous'
    image.onload = () => {
      window.clearTimeout(timeout)
      const verdict = measure(image)
      if (verdict === null) unreadable.add(src)
      else remember(src, verdict)
      resolve(verdict)
    }
    image.onerror = () => {
      window.clearTimeout(timeout)
      unreadable.add(src)
      resolve(null)
    }
    image.src = src
  })
  inflight.set(src, probe)
  return probe
}

/**
 * Verdict for a wordmark, seeded from the cache so a known dark logo paints white on its first frame. An
 * unknown one is probed once, offscreen, and the result only re-renders the lockup itself.
 */
export function useLogoIsDark(src?: string): boolean {
  const [black, setBlack] = useState(() => (src ? cachedLogoIsDark(src) : false))

  useEffect(() => {
    if (!src) return
    const cached = verdicts.get(src)
    if (cached !== undefined) {
      setBlack(cached)
      return
    }
    const persisted = storedVerdicts()[src]
    if (typeof persisted === 'boolean') {
      verdicts.set(src, persisted)
      setBlack(persisted)
      return
    }
    if (unreadable.has(src)) {
      setBlack(false)
      return
    }
    let live = true
    probeSrc(src).then((verdict) => {
      if (!live || verdict === null) return
      setBlack(verdict)
    })
    return () => {
      live = false
    }
  }, [src])

  return black
}

export type LogoStyle =
  | 'normal'
  | 'monochrome-dark'
  | 'two-tone-dark-accent'
  | 'dark-saturated'
  | 'knockout-dark'

const LOGO_STYLE_PREFIX = 'logo_style_v8_'
const LOGO_STYLE_INDEX = 'logo_style_v8_index'
const LEGACY_LOGO_STYLE_PREFIX = 'logo_style_v7_'
const LEGACY_LOGO_STYLE_INDEX = 'logo_style_v7_index'
let legacyLogoStylesCleared = false
const LOGO_STYLE_SAMPLE_SIZE = 48
const LOGO_STYLE_LIMIT = 500
const logoStyleMemory = new Map<string, LogoStyle>()
const logoStyleInflight = new Map<string, Promise<LogoStyle>>()
let logoStyleCanvas: HTMLCanvasElement | null = null

function getLogoStyleCanvas(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null
  logoStyleCanvas ??= document.createElement('canvas')
  logoStyleCanvas.width = LOGO_STYLE_SAMPLE_SIZE
  logoStyleCanvas.height = LOGO_STYLE_SAMPLE_SIZE
  return logoStyleCanvas.getContext('2d', { willReadFrequently: true })
}

function clearLegacyLogoStyles() {
  if (legacyLogoStylesCleared || typeof window === 'undefined') return
  legacyLogoStylesCleared = true
  try {
    const raw = window.localStorage.getItem(LEGACY_LOGO_STYLE_INDEX)
    const legacyUrls: unknown = raw ? JSON.parse(raw) : []
    if (Array.isArray(legacyUrls)) {
      for (const url of legacyUrls) {
        if (typeof url === 'string') window.localStorage.removeItem(LEGACY_LOGO_STYLE_PREFIX + url)
      }
    }
    window.localStorage.removeItem(LEGACY_LOGO_STYLE_INDEX)
  } catch {
    // Legacy entries are harmless if storage is unavailable or malformed.
  }
}

function classifyLogoStyle(ctx: CanvasRenderingContext2D, source: CanvasImageSource): LogoStyle {
  ctx.clearRect(0, 0, LOGO_STYLE_SAMPLE_SIZE, LOGO_STYLE_SAMPLE_SIZE)
  ctx.drawImage(source, 0, 0, LOGO_STYLE_SAMPLE_SIZE, LOGO_STYLE_SAMPLE_SIZE)
  const { data } = ctx.getImageData(0, 0, LOGO_STYLE_SAMPLE_SIZE, LOGO_STYLE_SAMPLE_SIZE)
  let visiblePixels = 0
  let darkPixels = 0
  let brightAccentPixels = 0
  let vibrantPixels = 0
  let whitePixels = 0
  let luminanceSum = 0

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    const a = data[i + 3]
    if (a < 20) continue
    visiblePixels++
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255
    const chroma = (max - min) / 255
    const saturation = max === 0 ? 0 : (max - min) / max
    luminanceSum += luminance
    if (luminance >= 0.72 && chroma < 0.20) whitePixels++
    if (
      luminance >= VIBRANT_LUMINANCE_MIN &&
      (chroma > VIBRANT_CHROMA || saturation > VIBRANT_SATURATION)
    ) {
      vibrantPixels++
    }
    // Saturated dark pixels are colour (ABC's red disc), not monochrome ink. Counting them as dark is
    // what flattened coloured emblems into a solid white circle.
    if (chroma > 0.35) brightAccentPixels++
    else if (luminance < 0.28) darkPixels++
  }

  if (visiblePixels === 0) return 'normal'
  // Vibrant colour is authored artwork: never classify it as monochrome dark, even if a thick border
  // or baked shadow accounts for most of the opaque pixels.
  if (vibrantPixels / visiblePixels >= VIBRANT_SHARE) return 'normal'
  const whiteRatio = whitePixels / visiblePixels
  if (whiteRatio >= 0.28) return 'normal'
  const darkRatio = darkPixels / visiblePixels
  const accentRatio = brightAccentPixels / visiblePixels
  const meanLuminance = luminanceSum / visiblePixels
  const enclosedCutout = hasEnclosedCutoutTopology(
    data,
    LOGO_STYLE_SAMPLE_SIZE,
    LOGO_STYLE_SAMPLE_SIZE,
    ALPHA_MIN,
  )
  if (darkRatio >= 0.65 && accentRatio < 0.10) {
    if (enclosedCutout) return 'knockout-dark'
    return whiteRatio < WHITE_SHARE && meanLuminance < DARK_MAX_LUMINANCE ? 'monochrome-dark' : 'normal'
  }
  // Dark blue/teal/purple with no real white ink: authored colour, but unreadable on dark art.
  if (meanLuminance < DARK_MAX_LUMINANCE && accentRatio >= 0.50 && whiteRatio < WHITE_SHARE) {
    return enclosedCutout ? 'knockout-dark' : 'dark-saturated'
  }
  if (darkRatio >= 0.20 && accentRatio >= 0.12) return 'two-tone-dark-accent'
  return 'normal'
}

function saveLogoStyle(url: string, style: LogoStyle) {
  logoStyleMemory.set(url, style)
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(LOGO_STYLE_PREFIX + url, style)
    const rawIndex = window.localStorage.getItem(LOGO_STYLE_INDEX)
    const index: string[] = rawIndex ? JSON.parse(rawIndex) : []
    if (!index.includes(url)) {
      index.push(url)
      while (index.length > LOGO_STYLE_LIMIT) {
        const oldest = index.shift()
        if (oldest) window.localStorage.removeItem(LOGO_STYLE_PREFIX + oldest)
      }
      window.localStorage.setItem(LOGO_STYLE_INDEX, JSON.stringify(index))
    }
  } catch {}
}

function loadLogoStyleProbe(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const probe = new window.Image()
    probe.crossOrigin = 'anonymous'
    probe.decoding = 'async'
    const timeout = window.setTimeout(() => {
      probe.src = ''
      resolve(null)
    }, PROBE_TIMEOUT_MS)
    probe.onload = () => {
      window.clearTimeout(timeout)
      resolve(probe)
    }
    probe.onerror = () => {
      window.clearTimeout(timeout)
      resolve(null)
    }
    probe.src = url
  })
}

export function analyzeLogoStyle(imgElement: HTMLImageElement | null, url?: string): Promise<LogoStyle> {
  if (typeof window === 'undefined' || !url) return Promise.resolve('normal')
  clearLegacyLogoStyles()
  const memory = logoStyleMemory.get(url)
  if (memory) return Promise.resolve(memory)
  const pending = logoStyleInflight.get(url)
  if (pending) return pending
  try {
    const stored = window.localStorage.getItem(LOGO_STYLE_PREFIX + url)
    if (
      stored === 'normal' ||
      stored === 'monochrome-dark' ||
      stored === 'two-tone-dark-accent' ||
      stored === 'dark-saturated' ||
      stored === 'knockout-dark'
    ) {
      logoStyleMemory.set(url, stored)
      return Promise.resolve(stored)
    }
  } catch {}

  const result = new Promise<LogoStyle>((resolve) => {
    const task = async () => {
      const ctx = getLogoStyleCanvas()
      if (!ctx) return resolve('normal')
      if (imgElement?.complete && imgElement.naturalWidth > 0) {
        try {
          const style = classifyLogoStyle(ctx, imgElement)
          saveLogoStyle(url, style)
          return resolve(style)
        } catch {}
      }
      const probe = await loadLogoStyleProbe(url)
      if (probe) {
        try {
          const style = classifyLogoStyle(ctx, probe)
          saveLogoStyle(url, style)
          return resolve(style)
        } catch {}
      }
      resolve('normal')
    }
    if ('requestIdleCallback' in window) {
      window.requestIdleCallback(() => void task(), { timeout: 120 })
    } else {
      setTimeout(() => void task(), 16)
    }
  })
  logoStyleInflight.set(url, result)
  void result.then(() => {
    if (logoStyleInflight.get(url) === result) logoStyleInflight.delete(url)
  })
  return result
}

export function useLogoStyle(src?: string): LogoStyle {
  const [style, setStyle] = useState<LogoStyle>(() => {
    if (!src) return 'normal'
    return logoStyleMemory.get(src) ?? 'normal'
  })

  useEffect(() => {
    if (!src) {
      setStyle('normal')
      return
    }
    const memory = logoStyleMemory.get(src)
    if (memory) {
      setStyle(memory)
      return
    }
    let live = true
    analyzeLogoStyle(null, src).then((next) => {
      if (live) setStyle(next)
    })
    return () => {
      live = false
    }
  }, [src])

  return style
}
