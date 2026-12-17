'use client'

import { useEffect, useState } from 'react'

/**
 * Wordmarks often ship with transparent padding baked into the file, so a logo whose ink is visually
 * 60 % of the canvas only fills 60 % of its slot and reads smaller than its neighbours even though
 * every logo uses the same `object-contain` box.
 *
 * This measures the tight ink box once per URL and caches it, so a transition never pays for a canvas
 * readback. Raster logos go through it - hero wordmarks (`hero-info.tsx`), shelf-card wordmarks
 * (`title-lockup.tsx`) and service marks (`service-logo.tsx`). App tiles are the one exception: those
 * are icons whose padding is part of the artwork, not empty canvas. SVGs are left as authored: an
 * SVG `getBBox()` measures from the viewport origin, so a non-zero `viewBox` origin would be shifted
 * and clipped by a tight rewrite. The authored `viewBox` already says what must be visible.
 */
const ALPHA_MIN = 10
/**
 * A file with no transparency at all (the demo trend logos are opaque `.webp` on a black canvas, and
 * the hero paints those through a luminance mask) carries its padding as near-black pixels instead.
 * Anything at or below this channel value is treated as that padding.
 */
const DARK_MAX = 24
/** Below this transparent share a file counts as opaque, so the near-black rule applies. */
const ALPHA_SHARE = 0.02
/** Reclaimed area below this is padding noise, not worth a second decode. */
const MIN_SAVED = 0.02
/** Longest side of the crop worth producing; the hero slot renders around 600 CSS px wide. */
const MAX_DIM = 1400
const IMAGE_TIMEOUT_MS = 9000
/** One shelf mounts ~7 wordmarks per row, so the cache has to hold a whole screen of logos. */
const CACHE_LIMIT = 64
const ABSOLUTE = /^https?:\/\//i
const SVG_URL = /\.svg(\?|#|$)/i

/** src -> trimmed data URL. `skipped` holds URLs that must stay as authored. */
const trimmed = new Map<string, string>()
const skipped = new Set<string>()
const inflight = new Map<string, Promise<string | null>>()
const order: string[] = []

/** Synchronous lookup, so an already-trimmed logo paints at its final size on the first frame. */
function cachedTrimmedLogo(src: string): string | null {
  return trimmed.get(src) ?? null
}

function remember(src: string, url: string) {
  trimmed.set(src, url)
  order.push(src)
  // Insertion-ordered: drop the oldest crops so a long session stays bounded.
  while (order.length > CACHE_LIMIT) {
    const oldest = order.shift()
    if (oldest) trimmed.delete(oldest)
  }
}

function grow(box: { left: number; top: number; right: number; bottom: number; hits: number }, x: number, y: number) {
  box.hits++
  if (x < box.left) box.left = x
  if (x > box.right) box.right = x
  if (y < box.top) box.top = y
  if (y > box.bottom) box.bottom = y
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new window.Image()
    image.decoding = 'async'
    const timeout = window.setTimeout(() => {
      image.src = ''
      reject(new Error('logo image load timed out'))
    }, IMAGE_TIMEOUT_MS)
    // Same-origin artwork needs no CORS opt-in; the shell answers TMDB/metahub with `*` anyway.
    if (ABSOLUTE.test(src)) image.crossOrigin = 'anonymous'
    image.onload = () => {
      window.clearTimeout(timeout)
      resolve(image)
    }
    image.onerror = () => {
      window.clearTimeout(timeout)
      reject(new Error('logo failed to load'))
    }
    image.src = src
  })
}

/** Tight ink box of a raster logo: alpha > 10, or (for a fully opaque file) brighter than the padding. */
function trimRaster(image: HTMLImageElement): string | null {
  const naturalW = Math.max(1, image.naturalWidth)
  const naturalH = Math.max(1, image.naturalHeight)
  const scale = Math.min(1, MAX_DIM / Math.max(naturalW, naturalH))
  const width = Math.max(1, Math.round(naturalW * scale))
  const height = Math.max(1, Math.round(naturalH * scale))

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.clearRect(0, 0, width, height)
  ctx.drawImage(image, 0, 0, width, height)

  let pixels: Uint8ClampedArray
  try {
    pixels = ctx.getImageData(0, 0, width, height).data
  } catch {
    // Tainted canvas: leave the wordmark as authored rather than guessing.
    return null
  }

  /** Alpha box and "visible ink" box, collected in one pass over the pixels. */
  const boxes = {
    alpha: { left: width, top: height, right: -1, bottom: -1, hits: 0 },
    ink: { left: width, top: height, right: -1, bottom: -1, hits: 0 },
  }
  for (let y = 0; y < height; y++) {
    const row = y * width * 4
    for (let x = 0; x < width; x++) {
      const offset = row + x * 4
      if (pixels[offset + 3] <= ALPHA_MIN) continue
      grow(boxes.alpha, x, y)
      const brightest = Math.max(pixels[offset], pixels[offset + 1], pixels[offset + 2])
      if (brightest > DARK_MAX) grow(boxes.ink, x, y)
    }
  }

  // Real transparency decides the crop; only a file with none falls back to the near-black padding.
  const transparentShare = 1 - boxes.alpha.hits / (width * height)
  const box = transparentShare >= ALPHA_SHARE ? boxes.alpha : boxes.ink
  if (box.right < box.left || box.bottom < box.top) return null

  const left = box.left
  const top = box.top
  const cropW = box.right - box.left + 1
  const cropH = box.bottom - box.top + 1
  if ((cropW * cropH) / (width * height) >= 1 - MIN_SAVED) return null

  const out = document.createElement('canvas')
  out.width = cropW
  out.height = cropH
  const outCtx = out.getContext('2d')
  if (!outCtx) return null
  outCtx.drawImage(canvas, left, top, cropW, cropH, 0, 0, cropW, cropH)
  return out.toDataURL('image/png')
}

/**
 * Trim one logo. Resolves `null` when the file has no padding to remove, its pixels cannot be read
 * (CORS/opaque), or it is not a logo we can measure - the caller then keeps the original URL.
 */
/**
 * Measure one logo at a time: each job is a full-size `getImageData` readback, and a shelf mount asks for
 * seven of them at once. Serialising keeps that work off the frame the row is arriving on; the results are
 * cached, so the queue only ever drains once per URL.
 */
let queue: Promise<unknown> = Promise.resolve()
function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task)
  queue = run.catch(() => undefined)
  return run
}

function trimLogo(src: string): Promise<string | null> {
  const known = trimmed.get(src)
  if (known) return Promise.resolve(known)
  if (skipped.has(src)) return Promise.resolve(null)
  const pending = inflight.get(src)
  if (pending) return pending
  // Never rewrite an SVG viewBox: see the file header. This keeps every authored mark complete.
  if (SVG_URL.test(src)) {
    skipped.add(src)
    return Promise.resolve(null)
  }

  const job = enqueue(async () => {
    try {
      const result = trimRaster(await loadImage(src))
      if (result) remember(src, result)
      else skipped.add(src)
      return result
    } catch {
      skipped.add(src)
      return null
    } finally {
      inflight.delete(src)
    }
  })

  inflight.set(src, job)
  return job
}

/**
 * Trimmed URL for a logo, seeded from the cache. An unknown logo renders as authored at first and swaps
 * to its trimmed version once - one re-render of the logo itself, nothing else.
 */
export function useTrimmedLogo(src?: string): string | null {
  const [result, setResult] = useState<{ src?: string; url: string | null }>(() => ({
    src,
    url: src ? cachedTrimmedLogo(src) : null,
  }))

  useEffect(() => {
    if (!src) {
      setResult({ src, url: null })
      return
    }
    const known = cachedTrimmedLogo(src)
    setResult({ src, url: known })
    if (known || skipped.has(src)) return
    let live = true
    trimLogo(src).then((next) => {
      if (live) setResult({ src, url: next })
    })
    return () => {
      live = false
    }
  }, [src])

  return result.src === src ? result.url : (src ? cachedTrimmedLogo(src) : null)
}
