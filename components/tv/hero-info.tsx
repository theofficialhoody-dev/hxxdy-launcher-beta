'use client'

import { memo, useState } from 'react'
import { Play } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { HeroSlide } from '@/lib/launcher-data'
import { ServiceBadge, StudioLogo } from './service-logo'
import { useStudioMark } from '@/lib/studio-logo'
import { useArtwork } from '@/lib/artwork'
import { useLogoStyle } from '@/lib/logo-luminance'
import { useTrimmedLogo } from '@/lib/logo-trim'
import { useLogoSources } from '@/lib/logo-resolver'

type HeroInfoProps = {
  slides: HeroSlide[]
  activeIndex: number
  focused: boolean
  pressed?: boolean
  visible: boolean
  paused: boolean
  slideDuration: number
  playRef: (el: HTMLElement | null) => void
  onHover: () => void
  onPlay: () => void
  onSelectSlide: (index: number) => void
}

export const HeroInfo = memo(function HeroInfo({
  slides,
  activeIndex,
  focused,
  pressed = false,
  visible,
  paused,
  slideDuration,
  playRef,
  onHover,
  onPlay,
  onSelectSlide,
}: HeroInfoProps) {
  const slide = slides[activeIndex]
  // Extra artwork from Fanart.tv / TMDB / TheTVDB. A miss, or a build with no keys, keeps the
  // Cinemeta wordmark and TMDB backdrop this slide already carries.
  const artworkPrefix = slide?.studioKey?.split(':')[0]
  const artworkKind =
    slide?.mediaType ??
    (artworkPrefix === 'movie' || artworkPrefix === 'series' ? artworkPrefix : undefined)
  const slideYear = slide?.year ?? slide?.meta.find((item) => /^\d{4}$/.test(item))
  // Studio that made the title, in place of the app it plays through. Bundled demo slides have neither a
  // `studioKey` nor a package, so they never trigger a lookup.
  const studio = useStudioMark(
    slide?.studioKey,
    slide?.studioKey || slide?.pkg ? slide?.title : undefined,
    artworkKind,
    slideYear,
  )
  const art = useArtwork(
    slide?.studioKey,
    artworkKind,
    slide?.title,
    slide?.logo,
    slideYear,
  )
  if (!slide) return <section aria-hidden="true" className="h-[72dvh]" />

  // A resolved mark always comes back transparent (SVG or alpha PNG), so it paints through the <img>
  // branch rather than the luminance mask used for the opaque bundled demo art.
  const heroLogo = slide.logo || art?.logo || ''
  const heroLogoIsAlpha = slide.logo ? !!slide.logoIsAlpha : !!art?.logo
  const logoFallbacks = [...(art?.logoCandidates ?? []), slide.logo]

  return (
    <section
      aria-roledescription="carousel"
      aria-label="Featured"
      // No `data-tv-paused` here: it froze every descendant, including the Play halo's press surge.
      // The slide timer pauses itself inline, and the stack's own attribute still covers modals/background.
      className={cn(
        'flex h-dvh flex-col justify-center px-[5vw] py-[8vh] transition-opacity duration-350 ease-out',
        visible ? 'opacity-100' : 'pointer-events-none opacity-0',
      )}
    >
      <div
        key={slide.id}
        aria-live="polite"
        className="flex max-w-[clamp(480px,66vw,1220px)] shrink-0 flex-col items-start gap-[1.4vh] animate-in fade-in slide-in-from-bottom-2 duration-500"
      >
        {/* Eyebrow and Service Badge */}
        <div className="flex items-center gap-[0.8vw] text-[clamp(11px,0.8vw,16px)]">
          {studio ? (
            // Original smoked-glass capsule for the hero attribution only.
            <span
              className="inline-flex items-center rounded-full px-[0.66em] py-[0.36em]"
              style={{
                backgroundColor: 'var(--tv-surface, rgba(0,0,0,0.55))',
                boxShadow: 'inset 0 0 0 1px var(--tv-glass-border, rgba(255,255,255,0.16))',
              }}
            >
              <StudioLogo
                key={studio.logo}
                mark={studio}
                className="h-[clamp(14px,1.15vw,22px)] w-auto max-w-[clamp(78px,6.4vw,126px)]"
              />
            </span>
          ) : studio === null ? (
            <ServiceBadge
              id={slide.service}
              name={slide.appName}
              icon={
                slide.appName === 'Nuvio' && slide.appIcon?.startsWith('https://launcher.local/__icon/')
                  ? 'https://launcher.local/__app_icon/com.nuvio.tv'
                  : slide.appIcon
              }
              iconClassName={slide.appName === 'Nuvio' ? 'rounded-[25%]' : undefined}
              withName
            />
          ) : null}
          <span className="font-medium uppercase tracking-[0.18em] text-white/75">{slide.eyebrow}</span>
        </div>

        {/* Dominant Apple TV-Style Title Logo Focal Point */}
        {heroLogo && heroLogoIsAlpha ? (
          <h2 className="relative flex h-[clamp(176px,30vh,400px)] w-[clamp(470px,64vw,1180px)] items-center">
            <span className="sr-only">{slide.title}</span>
            <TitleLogo
              key={heroLogo}
              src={heroLogo}
              sources={logoFallbacks}
              title={slide.title}
            />
          </h2>
        ) : !heroLogo ? (
          <h2 className="flex h-[clamp(176px,30vh,400px)] w-[clamp(470px,64vw,1180px)] items-end text-balance text-[clamp(46px,5.6vw,110px)] font-bold leading-[1.02] tracking-tight text-white [text-shadow:0_6px_28px_rgba(0,0,0,0.75)]">
            <span className="line-clamp-2">{slide.title}</span>
          </h2>
        ) : (
          <h2 className="relative flex h-[clamp(176px,30vh,400px)] w-[clamp(470px,64vw,1180px)] items-center">
            <span className="sr-only">{slide.title}</span>
            <HeroLogoMask src={heroLogo} sources={logoFallbacks} title={slide.title} />
          </h2>
        )}

        <div className="mt-[0.3vh] flex flex-wrap items-center gap-x-[0.7em] gap-y-2 text-[clamp(12px,0.92vw,18px)] text-white/85">
          {slide.meta.map((item, i) => (
            <span key={item} className="flex items-center gap-[0.7em]">
              {i > 0 && <span className="size-[0.25em] rounded-full bg-white/45" aria-hidden="true" />}
              {item}
            </span>
          ))}
          {slide.badges.length > 0 && (
            <span className="ml-[0.3em] flex gap-[0.4em]">
              {slide.badges.map((badge) => (
                <span
                  key={badge}
                  className="rounded-[0.35em] px-[0.48em] py-[0.12em] text-[0.76em] font-semibold tracking-wide text-white/95"
                  style={{
                    backgroundColor: 'var(--tv-glass, rgba(0,0,0,0.4))',
                    boxShadow: 'inset 0 0 0 1px var(--tv-glass-border, rgba(255,255,255,0.22))',
                  }}
                >
                  {badge}
                </span>
              ))}
            </span>
          )}
        </div>

        <p className="line-clamp-2 max-w-[clamp(320px,38vw,660px)] text-pretty text-[clamp(13px,0.98vw,19px)] leading-relaxed text-white/78 [text-shadow:0_1px_8px_rgba(0,0,0,0.65)]">
          {slide.synopsis}
        </p>
      </div>

      <div className="mt-[2.8vh] flex shrink-0 items-center justify-between gap-6">
        <div className="flex items-center gap-[1vw]">
          <button
            ref={playRef}
            type="button"
            onMouseEnter={onHover}
            onClick={onPlay}
            aria-label={`Play ${slide.title}`}
            className={cn(
              'relative inline-flex h-[clamp(48px,3.6vw,68px)] items-center justify-center rounded-full isolate outline-none transition-transform duration-250 ease-[cubic-bezier(0.2,0.8,0.2,1)]',
              focused ? 'scale-[1.05] text-white' : 'scale-100 text-white/90 hover:text-white',
            )}
          >
              {focused && (
                <span
                  aria-hidden="true"
                  className="tv-halo-glow z-0"
                  data-tv-pressed={pressed ? 'true' : undefined}
                  style={
                    {
                      '--tv-halo-spread': '-3px',
                      '--tv-halo-blur': '9px',
                      '--tv-aura-mid': '1.06',
                      '--tv-aura-grow': '1.075',
                      borderRadius: '9999px',
                    } as React.CSSProperties
                  }
                />
              )}
            {(focused || pressed) && (
              <span
                aria-hidden="true"
                className="tv-conic-border"
                style={{ borderRadius: '9999px' } as React.CSSProperties}
              />
            )}
            <span
              className="relative z-10 inline-flex h-full items-center justify-center gap-[0.7em] rounded-full px-[2.1em] text-[clamp(15px,1.12vw,22px)] font-bold"
              style={{
                background: focused
                  ? 'radial-gradient(ellipse 85% 80% at 30% 25%, var(--tv-glow, rgba(56,189,248,0.26)) 0%, var(--tv-glow-2, rgba(99,102,241,0.18)) 48%, transparent 82%), var(--tv-surface, rgba(10,11,16,0.96))'
                  : 'var(--tv-surface, rgba(10,11,16,0.82))',
                boxShadow: focused
                  ? '0 0 28px var(--tv-glow, rgba(56,189,248,0.34))'
                  : 'inset 0 0 0 1px var(--tv-glass-border, rgba(255,255,255,0.18))',
              }}
            >
              <Play
                className={cn(
                  'relative z-20 size-[1.12em] shrink-0 fill-white text-white',
                )}
                aria-hidden="true"
                style={{ filter: 'drop-shadow(0 1px 2px rgba(0, 0, 0, 0.45))' }}
              />
              <span
                className="relative z-20 whitespace-nowrap font-bold tracking-wide text-white"
                style={{ textShadow: '0 1px 2px rgba(0, 0, 0, 0.45)' }}
              >
                Play
              </span>
            </span>
          </button>
        </div>

        {/* Slide Switcher Indicators with a static gradient progress */}
        <div className="flex items-center gap-[0.35vw]" role="tablist" aria-label="Featured titles">
          {slides.map((s, index) => {
            const active = index === activeIndex
            return (
              <button
                key={s.id}
                type="button"
                role="tab"
                tabIndex={-1}
                aria-selected={active}
                aria-label={s.title}
                onClick={() => onSelectSlide(index)}
                className="group py-2 px-0.5 outline-none"
              >
                <span
                  className={cn(
                    'relative block h-[clamp(4px,0.34vw,7px)] overflow-hidden rounded-full bg-white/30 transition-[width,background-color] duration-400 ease-out',
                    active ? 'w-[clamp(28px,2.4vw,52px)]' : 'w-[clamp(6px,0.42vw,9px)] group-hover:bg-white/60',
                  )}
                >
                  {active && (
                    <span
                      key={s.id}
                      className="absolute inset-0 origin-left rounded-full animate-slide-progress overflow-hidden"
                      style={{
                        animationDuration: `${slideDuration}ms`,
                        animationPlayState: paused ? 'paused' : 'running',
                        boxShadow: '0 0 10px var(--tv-accent, #38bdf8), 0 0 16px var(--tv-glow, rgba(56,189,248,0.35))',
                      }}
                    >
                      <span aria-hidden="true" className="tv-static-fill absolute inset-0 rounded-full" />
                    </span>
                  )}
                </span>
              </button>
            )
          })}
        </div>
      </div>
    </section>
  )
})

function TitleLogo({ src, sources, title }: { src: string; sources: Array<string | undefined>; title: string }) {
  const resolved = useLogoSources(`title:${title}`, [src, ...sources])
  const logoUrl = resolved.url
  const logoStyle = useLogoStyle(logoUrl ?? undefined)
  // Tight ink box, cached per URL: padding baked into the file no longer shrinks the wordmark.
  const trimmed = useTrimmedLogo(logoUrl ?? undefined)
  const [untrimmedUrl, setUntrimmedUrl] = useState<string | null>(null)
  const isTrimmed = !!logoUrl && !!trimmed && trimmed !== logoUrl && untrimmedUrl !== logoUrl
  const imageSrc = logoUrl ? (isTrimmed ? trimmed : logoUrl) : null
  if (!imageSrc) {
    return (
      <span className="flex h-full items-end text-balance text-[clamp(46px,5.6vw,110px)] font-bold leading-[1.02] tracking-tight text-white [text-shadow:0_6px_28px_rgba(0,0,0,0.75)]">
        {title}
      </span>
    )
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={imageSrc}
      alt=""
      onLoad={(event) => {
        if (event.currentTarget.naturalWidth <= 1) {
          if (isTrimmed && logoUrl) setUntrimmedUrl(logoUrl)
          else resolved.onError()
          return
        }
        resolved.onLoad()
      }}
      onError={() => {
        if (isTrimmed && logoUrl) setUntrimmedUrl(logoUrl)
        else resolved.onError()
      }}
      className={cn(
        // ONE lockup box for every wordmark: at most 82 % of the band's width and 92 % of its height, so a
        // 5:1 logo cannot run the full 64vw while a square one stands 176 px tall. Anything wider than the
        // box is scaled down, which pulls the extremes closer together instead of letting them dominate.
        'h-auto max-h-[92%] w-auto max-w-[82%] object-contain object-left',
      )}
      style={{
        filter:
          logoStyle === 'monochrome-dark'
            ? 'brightness(0) invert(0.92) drop-shadow(0 1px 2px rgba(0, 0, 0, 0.90)) drop-shadow(0 3px 10px rgba(0, 0, 0, 0.72))'
            : 'drop-shadow(0 2px 6px rgba(0, 0, 0, 0.78))',
      }}
      decoding="async"
    />
  )
}

/** Non-alpha hero wordmarks (mask-painted): the trim swaps the URL in both the paint and the mask. */
function HeroLogoMask({ src, sources, title }: { src: string; sources: Array<string | undefined>; title: string }) {
  const resolved = useLogoSources(`title:${title}`, [src, ...sources])
  const logoUrl = resolved.url
  const trimmed = useTrimmedLogo(logoUrl ?? undefined)
  const [untrimmedUrl, setUntrimmedUrl] = useState<string | null>(null)
  const isTrimmed = !!logoUrl && !!trimmed && trimmed !== logoUrl && untrimmedUrl !== logoUrl
  const url = logoUrl ? (isTrimmed ? trimmed : logoUrl) : null
  if (!url) {
    return (
      <span className="flex h-full items-end text-balance text-[clamp(46px,5.6vw,110px)] font-bold leading-[1.02] tracking-tight text-white [text-shadow:0_6px_28px_rgba(0,0,0,0.75)]">
        {title}
      </span>
    )
  }
  return (
    <>
      {/* Detect load failures for the CSS-mask path without changing its rendered layout. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={url}
        alt=""
        aria-hidden="true"
        className="hidden"
        onLoad={(event) => {
          if (event.currentTarget.naturalWidth <= 1) {
            if (isTrimmed && logoUrl) setUntrimmedUrl(logoUrl)
            else resolved.onError()
            return
          }
          resolved.onLoad()
        }}
        onError={() => {
          if (isTrimmed && logoUrl) setUntrimmedUrl(logoUrl)
          else resolved.onError()
        }}
      />
      <span
        aria-hidden="true"
        // Same lockup box as the <img> branch, so the mask remains aligned with the title anchor.
        className="absolute left-0 top-[4%] h-[92%] w-[82%] bg-contain bg-left bg-no-repeat"
        style={{
          filter:
            'brightness(0) invert(0.92) drop-shadow(0 1px 2px rgba(0, 0, 0, 0.90)) drop-shadow(0 3px 10px rgba(0, 0, 0, 0.72))',
          backgroundImage: `url(${url})`,
          maskImage: `url(${url})`,
          WebkitMaskImage: `url(${url})`,
          maskMode: 'luminance',
          maskSize: 'contain',
          WebkitMaskSize: 'contain',
          maskRepeat: 'no-repeat',
          WebkitMaskRepeat: 'no-repeat',
          maskPosition: 'left center',
          WebkitMaskPosition: 'left center',
        }}
      />
    </>
  )
}