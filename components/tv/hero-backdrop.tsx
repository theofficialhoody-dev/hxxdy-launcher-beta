'use client'

import { memo, useCallback, useEffect, useRef, useState } from 'react'
import Image from 'next/image'
import { motion } from 'motion/react'
import { cn } from '@/lib/utils'
import type { ResolvedQuality } from '@/lib/device-quality'
import type { HeroSlide } from '@/lib/launcher-data'
import { hasNativeLiveWallpaper, pauseLiveWallpaper, playLiveWallpaper, stopLiveWallpaper } from '@/lib/native-bridge'
import { useArtwork, useImageFallback } from '@/lib/artwork'

/** Immersive art that has already been requested, kept alive so a decoded frame is ready to show. */
const decodedImmersive = new Map<string, HTMLImageElement>()
const IMMERSIVE_CACHE_LIMIT = 3

function rememberImmersive(src: string, image: HTMLImageElement) {
  decodedImmersive.set(src, image)
  while (decodedImmersive.size > IMMERSIVE_CACHE_LIMIT) {
    const oldest = decodedImmersive.keys().next().value
    if (oldest === undefined) break
    decodedImmersive.delete(oldest)
  }
}

/** Same asset the <video> fallback plays; the shell maps it onto the APK's www/ assets. */
const WALLPAPER_URL = '/assets/aistudio/goku-black-wallpaper.mp4'

function HeroSlideBackdrop({
  slide,
  active,
  priority,
  kenBurns,
  dimmed,
}: {
  slide: HeroSlide
  active: boolean
  priority: boolean
  kenBurns: boolean
  dimmed: boolean
}) {
  const artworkPrefix = slide.studioKey?.split(':')[0]
  const artworkKind =
    slide.mediaType ??
    (artworkPrefix === 'movie' || artworkPrefix === 'series' ? artworkPrefix : undefined)
  const title = slide.studioKey || slide.pkg ? slide.title : undefined
  const year = slide.year ?? slide.meta.find((value) => /^\d{4}$/.test(value))
  const art = useArtwork(slide.studioKey, artworkKind, title, slide.logo, year)
  const image = useImageFallback([slide.backdrop, ...(art?.backdropCandidates ?? [])])

  return (
    <Image
      src={image.src}
      alt=""
      fill
      loading="eager"
      decoding="async"
      priority={priority}
      sizes="100vw"
      referrerPolicy="no-referrer"
      onError={image.onError}
      className={cn('object-cover', active && kenBurns && (dimmed ? 'scale-[1.05]' : 'animate-kenburns'))}
    />
  )
}

export const HeroBackdrop = memo(function HeroBackdrop({
  slides,
  activeIndex,
  dimmed,
  immersiveBackdrop = null,
  kenBurns = true,
  liveWallpaper = true,
  paused = false,
  holdVideo = false,
  quality = 'high',
}: {
  slides: HeroSlide[]
  activeIndex: number
  dimmed: boolean
  immersiveBackdrop?: string | null
  kenBurns?: boolean
  liveWallpaper?: boolean
  paused?: boolean
  /** Stop the decoder without hiding the surface: a shelf sliding needs the frame budget, and the frozen
   *  frame keeps the page's transparency intact so nothing flashes. */
  holdVideo?: boolean
  /** LOW skips the wallpaper decoder entirely; MEDIUM keeps the design visually identical to HIGH. */
  quality?: ResolvedQuality
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const immersiveActive = Boolean(immersiveBackdrop)
  const videoEnabled = liveWallpaper !== false && quality !== 'low'

  /** The shell decodes the wallpaper on a native SurfaceView; a browser keeps the <video> path. */
  const [nativeVideo, setNativeVideo] = useState(false)
  /** The wallpaper belongs on screen only on the dimmed hero: never in a shelf, modal or overlay. */
  const wallpaperActive = dimmed && videoEnabled && !paused && !immersiveActive

  // Layered cross-fade: the previous backdrop stays fully opaque underneath until the next artwork has
  // decoded and faded in, so changing a card can never expose the black base through a gap.
  const [layers, setLayers] = useState<{ src: string; ready: boolean }[]>(() =>
    immersiveBackdrop ? [{ src: immersiveBackdrop, ready: false }] : [],
  )
  const pruneRef = useRef<number | undefined>(undefined)

  const markReady = useCallback((src: string) => {
    setLayers((prev) => prev.map((layer) => (layer.src === src && !layer.ready ? { ...layer, ready: true } : layer)))
    window.clearTimeout(pruneRef.current)
    // The cross-fade runs 450 ms; older frames are dropped once the newest one is fully opaque.
    pruneRef.current = window.setTimeout(() => setLayers((prev) => prev.slice(-1)), 520)
  }, [])

  useEffect(() => {
    if (!immersiveBackdrop) {
      pruneRef.current = window.setTimeout(() => setLayers([]), 560)
      return () => window.clearTimeout(pruneRef.current)
    }
    setLayers((prev) =>
      prev[prev.length - 1]?.src === immersiveBackdrop
        ? prev
        : [...prev, { src: immersiveBackdrop, ready: false }].slice(-2),
    )
  }, [immersiveBackdrop])

  useEffect(() => () => window.clearTimeout(pruneRef.current), [])

  // Ready means decoded, not merely requested: only then does the new layer fade in over the old one.
  useEffect(() => {
    const src = immersiveBackdrop
    if (!src) return
    let image = decodedImmersive.get(src)
    if (!image) {
      image = new window.Image()
      image.decoding = 'async'
      image.src = src
      rememberImmersive(src, image)
    }
    const cached = image
    if (cached.complete && cached.naturalWidth > 0) {
      markReady(src)
      return
    }
    const onLoad = () => markReady(src)
    cached.addEventListener('load', onLoad)
    return () => cached.removeEventListener('load', onLoad)
  }, [immersiveBackdrop, markReady])

  useEffect(() => {
    setNativeVideo(hasNativeLiveWallpaper())
  }, [])

  useEffect(() => {
    if (nativeVideo) {
      document.documentElement.dataset.nativeVideo = wallpaperActive ? 'true' : 'false'
      if (wallpaperActive && !holdVideo) playLiveWallpaper(WALLPAPER_URL)
      else pauseLiveWallpaper()
      return
    }
    const video = videoRef.current
    if (!video) return

    video.defaultMuted = true
    video.muted = true

    if (wallpaperActive) {
      const playPromise = video.play()
      if (playPromise !== undefined) {
        playPromise.catch(() => {
          // Inline autoplay safe catch
        })
      }
    } else {
      video.pause()
    }
  }, [nativeVideo, wallpaperActive, holdVideo])

  useEffect(() => {
    if (!nativeVideo) return
    const resume = () => {
      if (wallpaperActive && !holdVideo) playLiveWallpaper(WALLPAPER_URL)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') pauseLiveWallpaper()
      else resume()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('launcher:resume', resume)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('launcher:resume', resume)
    }
  }, [nativeVideo, wallpaperActive, holdVideo])

  useEffect(
    () => () => {
      if (!hasNativeLiveWallpaper()) return
      stopLiveWallpaper()
      delete document.documentElement.dataset.nativeVideo
    },
    [],
  )

  return (
    <div className="absolute inset-0 overflow-hidden" aria-hidden="true" data-tv-paused={paused || undefined}>
      {/* Primary Hero Slide Backdrops */}
      {slides.map((slide, index) => {
        const active = index === activeIndex
        const n = slides.length
        // Only the current, next and previous slides stay mounted to keep decoded image memory low.
        if (!(active || index === (activeIndex + 1) % n || index === (activeIndex - 1 + n) % n)) return null
        return (
          <div
            key={slide.id}
            className={cn(
              'absolute inset-0 transition-opacity duration-500 ease-out',
              active && !immersiveActive && !(nativeVideo && wallpaperActive) ? 'opacity-100' : 'opacity-0',
            )}
          >
            <HeroSlideBackdrop
              slide={slide}
              active={active}
              priority={index === 0}
              kenBurns={kenBurns}
              dimmed={dimmed}
            />
          </div>
        )
      })}

      {/* Merged Hero Vignette + Ambient Scrim */}
      <div
        className={cn(
          'pointer-events-none absolute inset-0 transition-opacity duration-500 ease-out',
          dimmed && videoEnabled && !immersiveActive ? 'opacity-0' : 'opacity-100',
        )}
        style={{
          background: `
            linear-gradient(to bottom, rgba(0, 0, 0, 0.42) 0%, transparent 20%),
            linear-gradient(to right, rgba(0, 0, 0, 0.72) 0%, rgba(0, 0, 0, 0.2) 32%, transparent 65%),
            radial-gradient(ellipse 52% 48% at 24% 52%, rgba(0, 0, 0, 0.46) 0%, transparent 75%),
            linear-gradient(to top, var(--tv-bg, #000000) 0%, rgba(0, 0, 0, 0.48) 20%, transparent 52%),
            radial-gradient(circle at 50% 50%, transparent 50%, rgba(0, 0, 0, 0.23) 85%, color-mix(in srgb, var(--tv-bg, #000000) 65%, transparent) 100%)
          `,
        }}
      />

      {/* Thematic Ambient Aura Layer scaled by Theme Studio intensity */}
      <div
        className="pointer-events-none absolute inset-0 transition-opacity duration-300"
        style={{
          opacity: 'calc(0.85 * var(--tv-glow-scale, 1))',
          background: `
            radial-gradient(ellipse 85% 60% at 70% 25%, var(--tv-glow, rgba(56, 189, 248, 0.24)), transparent 65%),
            radial-gradient(ellipse 70% 50% at 15% 80%, var(--tv-glow-2, rgba(99, 102, 241, 0.18)), transparent 70%)
          `,
        }}
      />

      {/* Only mounted when enabled so the video decoder isn't initialised for nothing. */}
      {videoEnabled && (
        <div
          className={cn(
            'absolute inset-0 overflow-hidden transition-opacity duration-500 ease-out',
            dimmed && !immersiveActive ? 'opacity-100' : 'pointer-events-none opacity-0',
          )}
        >
          {!nativeVideo && (
            <video
              ref={videoRef}
              loop
              muted
              playsInline
              preload="metadata"
              poster="/assets/aistudio/goku-black-poster.jpg"
              className="absolute inset-0 h-full w-full object-cover"
            >
              <source src={WALLPAPER_URL} type="video/mp4" />
            </video>
          )}

          {/* Merged Cinematic Scrim Overlay for Live Wallpaper */}
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              backgroundColor: 'rgba(0, 0, 0, 0.3)',
              backgroundImage:
                'linear-gradient(to right, rgba(0,0,0,0.72) 0%, rgba(0,0,0,0.2) 32%, transparent 65%), radial-gradient(ellipse 52% 48% at 24% 52%, rgba(0,0,0,0.46) 0%, transparent 75%), linear-gradient(to bottom, rgba(0,0,0,0.75) 0%, rgba(0,0,0,0) 100%), linear-gradient(to top, var(--tv-bg, #000000) 0%, rgba(0,0,0,0.38) 45%, transparent 100%)',
              backgroundSize: '100% 100%, 100% 100%, 100% 22vh, 100% 48vh',
              backgroundPosition: 'left top, left top, left top, left bottom',
              backgroundRepeat: 'no-repeat',
            }}
          />
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              opacity: 'calc(0.9 * var(--tv-glow-scale, 1))',
              background: `
                radial-gradient(circle at 50% 45%, transparent 35%, rgba(0, 0, 0, 0.35) 100%),
                radial-gradient(ellipse 90% 60% at 50% 85%, var(--tv-glow, transparent), transparent 70%),
                radial-gradient(ellipse 65% 45% at 15% 20%, var(--tv-glow-2, transparent), transparent 70%)
              `,
            }}
          />
        </div>
      )}

      {/* Standard Fallback Dimmer when live wallpaper is disabled */}
      <div
        className={cn(
          'absolute inset-0 transition-opacity duration-500 ease-out',
          dimmed && !immersiveActive && !videoEnabled ? 'opacity-65' : 'pointer-events-none opacity-0',
        )}
        style={{ backgroundColor: 'var(--tv-bg, #000000)' }}
      />

      {/* Android TV Immersive List Full-Viewport Backdrop */}
      <div
        className={cn(
          'pointer-events-none absolute inset-0 overflow-hidden transition-opacity duration-500 ease-out',
          immersiveActive ? 'opacity-100' : 'opacity-0',
        )}
        style={{ backgroundColor: 'var(--tv-bg, #000000)' }}
      >
        {layers.map((layer) => (
          <motion.div
            key={layer.src}
            initial={{ opacity: 0, scale: 1.02 }}
            animate={{ opacity: layer.ready ? 1 : 0, scale: 1.06 }}
            transition={{
              opacity: { duration: 0.45, ease: [0.22, 1, 0.36, 1] },
              scale: { duration: 10, ease: 'easeOut' },
            }}
            className={cn('absolute inset-0', immersiveActive && 'will-change-transform')}
          >
            <Image
              src={layer.src}
              alt=""
              fill
              loading="eager"
              decoding="async"
              sizes="100vw"
              referrerPolicy="no-referrer"
              className="object-cover object-center"
            />
          </motion.div>
        ))}

        {/* Immersive Stage Scrims & Theme Studio Accent Aura */}
        <div
          className="absolute inset-0"
          style={{
            background: `
              radial-gradient(ellipse 85% 68% at 50% 42%, rgba(0,0,0,0.52) 0%, rgba(0,0,0,0.82) 100%),
              linear-gradient(to bottom, rgba(0,0,0,0.78) 0%, rgba(0,0,0,0.34) 28%, rgba(0,0,0,0.38) 68%, var(--tv-bg, #000000) 100%)
            `,
          }}
        />
        <div
          className="absolute inset-0"
          style={{
            opacity: 'calc(0.75 * var(--tv-glow-scale, 1))',
            background: `
              radial-gradient(ellipse 68% 52% at 50% 24%, var(--tv-glow, rgba(56,189,248,0.2)), transparent 70%),
              radial-gradient(ellipse 58% 46% at 50% 80%, var(--tv-glow-2, rgba(99,102,241,0.16)), transparent 72%)
            `,
          }}
        />
      </div>
    </div>
  )
})
