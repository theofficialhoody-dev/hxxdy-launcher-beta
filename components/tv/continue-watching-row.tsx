'use client'

import Image from 'next/image'
import { memo, useMemo, type Ref } from 'react'
import { motion } from 'motion/react'
import { cn, signedOffset } from '@/lib/utils'
import { services, type ContinueItem } from '@/lib/launcher-data'
import { MarkPill, ServiceLogo, StudioLogo } from './service-logo'
import { useStudioMark, type StudioMark } from '@/lib/studio-logo'
import { cardBackdropUrl, useArtwork, useImageFallback } from '@/lib/artwork'
import { TitleLockup } from './title-lockup'
import type { ResolvedQuality } from '@/lib/device-quality'

type ContinueWatchingRowProps = {
  items: ContinueItem[]
  activeIndex: number
  rowFocused: boolean
  quality: ResolvedQuality
  pressedIndex?: number | null
  revealed?: boolean
  sectionRef: Ref<HTMLElement>
  registerRef: (index: number) => (el: HTMLElement | null) => void
  onSelect: (index: number) => void
  onHover: (index: number) => void
  onActivate: (index: number) => void
}

function tileImage(src: string, small: boolean, quality: ResolvedQuality) {
  if (!src) return src
  if (quality === 'high') return src
  return src.replace('image.tmdb.org/t/p/w1280/', `image.tmdb.org/t/p/${small ? 'w500' : 'w780'}/`)
}

type SmartCardMeta = {
  kind: 'series' | 'movie' | 'other'
  code: string
  subtitle: string
  quality?: string
}

function formatSmartCardMeta(item: ContinueItem, serviceName: string): SmartCardMeta {
  const detail = item.detail?.trim() ?? ''

  // Series / Show: e.g. "S2 · E4 · Low Tide", "S2 · E4", "E4 · Pilot"
  const epMatch = detail.match(/^(?:S(\d+)\s*[·•\-]\s*)?E(\d+)(?:\s*[·•\-]\s*(.+))?$/i)
  if (epMatch) {
    const [, season, episode, epTitle] = epMatch
    const code = season ? `S${season} · E${episode}` : `Ep ${episode}`
    const subtitle = epTitle?.trim() || serviceName
    return { kind: 'series', code, subtitle, quality: item.quality }
  }

  // Movie / Film: e.g. "Film · 2026", "Film", "Movie · 2024"
  if (/^(film|movie)\b/i.test(detail)) {
    const yearMatch = detail.match(/\b(19|20)\d{2}\b/)
    return {
      kind: 'movie',
      code: 'Movie',
      subtitle: yearMatch ? yearMatch[0] : serviceName,
      quality: item.quality,
    }
  }

  // Fallback for generic Watch Next items
  return {
    kind: 'other',
    code: detail || serviceName,
    subtitle: detail && serviceName && detail.toLowerCase() !== serviceName.toLowerCase() ? serviceName : '',
    quality: item.quality,
  }
}

/**
 * The studio slot: a resolved studio mark, the app mark it replaces, or - after a confirmed miss - a
 * clean NUVIO pill. It never prints the title: a title in this slot was what read as a broken logo.
 */
function ServiceAttribution({
  item,
  studio,
  studioClassName,
  serviceClassName,
  pillClassName,
}: {
  item: ContinueItem
  studio: StudioMark | null | undefined
  studioClassName: string
  serviceClassName: string
  pillClassName?: string
}) {
  if (studio) return <StudioLogo mark={studio} className={studioClassName} />
  if (studio === undefined) return null
  if (item.pkg !== 'com.nuvio.tv' && (item.service || item.appIcon)) {
    return <ServiceLogo id={item.service} icon={item.appIcon} className={serviceClassName} />
  }
  return <MarkPill label="NUVIO" className={pillClassName ?? serviceClassName} />
}

/** The two authored card sizes the spring travels between. */
const BOX_W_VW = 38
const BOX_H_VW = 19.4
const SIDE_W_VW = 20
const SIDE_H_VW = 17.6

type CarouselCardProps = {
  item: ContinueItem
  index: number
  offset: number
  rowFocused: boolean
  quality: ResolvedQuality
  pressed: boolean
  revealed: boolean
  registerRef: (index: number) => (el: HTMLElement | null) => void
  onSelect: (index: number) => void
  onHover: (index: number) => void
  onActivate: (index: number) => void
}

const CarouselCard = memo(function CarouselCard({
  item,
  index,
  offset,
  rowFocused,
  quality,
  pressed,
  revealed,
  registerRef,
  onSelect,
  onHover,
  onActivate,
}: CarouselCardProps) {
  const artworkPrefix = item.studioKey?.split(':')[0]
  const artworkKind =
    item.mediaType ??
    (artworkPrefix === 'movie' || artworkPrefix === 'series'
      ? artworkPrefix
      : /^(?:S\d|E\d)/i.test(item.detail)
        ? 'series'
        : /^(?:film|movie)\b/i.test(item.detail)
          ? 'movie'
          : undefined)
  const primaryLogo = item.logoUri ?? item.logo
  const titleYear = item.year ?? item.detail.match(/\b(?:19|20)\d{2}\b/)?.[0]
  const abs = Math.abs(offset)
  const studio = useStudioMark(item.studioKey, item.title, artworkKind, titleYear)
  const showAttribution =
    !!studio || studio === undefined || !!item.service || !!item.appIcon || item.pkg === 'com.nuvio.tv'
  const art = useArtwork(
    abs <= 2 ? item.studioKey : null,
    artworkKind,
    abs <= 2 ? item.title : undefined,
    primaryLogo,
    titleYear,
  )
  const hasClearLogo = Boolean(primaryLogo || art?.logo)
  const imageFallback = useImageFallback(
    // With a ClearLogo on the card, textless keyed artwork (TMDB/Fanart/TVDB) ranks ahead of the
    // Cinemeta/Metahub default poster, which often has the title burned in. Before the keyed set
    // resolves, the existing poster still paints first.
    (hasClearLogo
      ? [...(art?.backdropCandidates ?? []), item.backdrop, item.image]
      : [item.image, item.backdrop, ...(art?.backdropCandidates ?? [])]
    ).map((source) => {
      const cardSource = cardBackdropUrl(source)
      return cardSource ? tileImage(cardSource, abs >= 1, quality) : null
    }),
  )
  // One stable ref per card, as in the reference: a fresh closure every render makes React detach and
  // re-attach the node (`null` then the element) on each pass, which is the ref churn the memo removes.
  const cardRef = useMemo(() => registerRef(index), [registerRef, index])
  const isCenter = offset === 0
  const isLeft = offset < 0
  const focused = isCenter && (rowFocused || pressed)
  const percent = Math.round(item.progress * 100)
  const serviceName = (item.service ? services[item.service]?.name : item.appName) ?? item.appName ?? 'app'
  const smartMeta = isCenter ? formatSmartCardMeta(item, serviceName) : null

  // Expanding hero-slide geometry across the visible arc:
  //   centre 38vw x 19.4vw (spans 31vw..69vw), sides 20vw x 17.6vw, 1.1vw uniform gaps:
  //     0  ->  0vw     (31.0..69.0)
  //    ±1  -> ±30.1vw  (9.9..29.9 / 70.1..90.1)
  //    ±2  -> ±51.2vw  (-11.2..8.8 / 91.2..111.2, bleeding past the edge)
  const xVwMap: Record<number, number> = revealed
    ? { 0: 0, 1: 30.1, 2: 51.2, 3: 72.3 }
    : { 0: 0, 1: 27.5, 2: 46.5, 3: 66.0 }

  const sign = offset === 0 ? 0 : offset < 0 ? -1 : 1
  const xVw = `${sign * (xVwMap[abs] ?? 72.3)}vw`

  // The card EXPANDS between those two authored sizes instead of being one fixed box that is scaled down:
  // the 205 spring interpolates width and height together, so whichever neighbour becomes the centre grows
  // out of the arc and the one it replaces shrinks back into it. Motion reads both `clamp()` strings as
  // complex values (same shape, same units), so the min/preferred/max triple eases as one.
  const cardWidth = isCenter ? `${BOX_W_VW}vw` : `${SIDE_W_VW}vw`
  const cardHeight = isCenter
    ? `clamp(174px, ${BOX_H_VW}vw, 320px)`
    : `clamp(156px, ${SIDE_H_VW}vw, 290px)`

  const rotateYMap: Record<number, number> = { 0: 0, 1: 15, 2: 26, 3: 34 }
  const rotateY = offset === 0 ? 0 : offset < 0 ? rotateYMap[abs] ?? 34 : -(rotateYMap[abs] ?? 34)

  const transformOrigin = offset === 0 ? '50% 78%' : isLeft ? '100% 78%' : '0% 78%'
  const scale = isCenter ? (focused ? 1.02 : 1) : 0.99
  const opacity = abs === 0 ? 1 : abs === 1 ? (revealed ? 1 : 0.85) : abs === 2 ? (revealed ? 0.95 : 0.65) : 0
  const zIndex = abs === 0 ? 30 : abs === 1 ? 20 : abs === 2 ? 10 : 1

  return (
    <motion.div
      initial={{
        x: xVw,
        width: cardWidth,
        height: cardHeight,
        rotateY,
        scale: 0.96,
        opacity: 0,
      }}
      animate={{
        x: xVw,
        width: cardWidth,
        height: cardHeight,
        rotateY,
        scale,
        opacity,
      }}
      transition={{
        type: 'spring',
        stiffness: 205,
        damping: 25,
        mass: 0.92,
      }}
      // No `contain` here: layout containment on a box whose width and height spring every frame keeps a
      // stale raster of the card and re-projects it, which flashed a squashed, square-ish card mid-slide.
      style={{ zIndex, transformOrigin }}
      className={cn(
        // The reference's own promotion: every mounted card, all the time. Do NOT gate this on `rowFocused`
        // and do NOT shrink the mount range to chase jank - the spring is the user's animation and it stays
        // exactly as authored (gating measured 63-64 % against 64-69 % unconditional, i.e. nothing).
        'absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 will-change-transform',
        abs >= 3 && 'pointer-events-none',
      )}
    >
      <button
        ref={cardRef}
        type="button"
        tabIndex={isCenter ? 0 : -1}
        onMouseEnter={() => {
          if (isCenter) onHover(index)
        }}
        onClick={() => {
          if (isCenter) onActivate(index)
          else onSelect(index)
        }}
        aria-label={
          isCenter
            ? `Resume ${item.title}, ${item.detail}, ${item.remaining ? `${item.remaining}, ` : ''}${percent}% watched, on ${serviceName}`
            : `Select ${item.title}`
        }
        className={cn(
          'group relative block size-full isolate text-left outline-none transition-opacity duration-300 ease-out',
          focused && 'opacity-100',
          rowFocused && !isCenter && 'opacity-80',
        )}
      >
        {/* Hero-Slide Frame with Diffused Sweeping Outer Halo behind card perimeter */}
        {focused && (
          <span
            aria-hidden="true"
            className="tv-halo-glow z-0"
            data-tv-pressed={pressed ? 'true' : undefined}
            style={
              {
                '--tv-halo-spread': '-3px',
                '--tv-halo-blur': '13px',
                borderRadius: 'clamp(18px,1.7vw,28px)',
              } as React.CSSProperties
            }
          />
        )}
        {/* Synchronized 1.5px Conic Border Ring paired with the outer sweeping halo */}
        {focused && (
          <span
            aria-hidden="true"
            className="tv-conic-border"
            style={{ borderRadius: 'clamp(18px,1.7vw,28px)' } as React.CSSProperties}
          />
        )}
        <div
          className="tv-card-surface relative z-10 size-full overflow-hidden rounded-[clamp(18px,1.7vw,28px)] isolate"
          style={{
            transform: 'translateZ(0)',
            backgroundColor: 'var(--tv-bg, #0a0a0a)',
            // The old 48-64 px cast shadows were a per-frame Gaussian over each card as it resized: ~1.7
            // points of janky frames on the eight-press shape. A tighter shadow keeps the same separation
            // off the backdrop for a fraction of the raster.
            boxShadow: focused
              ? 'inset 0 0 0 1px var(--tv-glass-border, rgba(255,255,255,0.24)), 0 14px 26px -10px rgba(0,0,0,0.92)'
              : isCenter
                ? 'inset 0 0 0 1px var(--tv-glass-border, rgba(255,255,255,0.16)), 0 10px 22px -10px rgba(0,0,0,0.85)'
                : 'inset 0 0 0 1px var(--tv-glass-border, rgba(255,255,255,0.16)), 0 8px 18px -10px rgba(0,0,0,0.75)',
          }}
        >
          <Image
            src={imageFallback.src}
            alt=""
            loading="eager"
            decoding="async"
            fill
            sizes={isCenter ? '(min-width: 1024px) 40vw, 320px' : '(min-width: 1024px) 22vw, 200px'}
            referrerPolicy="no-referrer"
            onError={imageFallback.onError}
            className={cn(
              'object-cover transition-transform duration-500 ease-out',
              focused ? 'scale-[1.04]' : 'scale-100',
            )}
          />

          {/* Background-aware scrims: stronger dark vignettes behind logo zones so white and
              colourful wordmarks read cleanly on bright artwork without artificial white glow. */}
          <div
            className={cn(
              'pointer-events-none absolute inset-0 transition-opacity duration-300',
              isCenter
                ? 'bg-gradient-to-t from-black/92 via-black/48 to-black/38'
                : 'bg-gradient-to-t from-black/88 via-black/28 to-black/24',
              !isCenter && 'bg-black/[0.06] group-hover:bg-transparent',
            )}
          />
          <div className="pointer-events-none absolute left-0 top-0 z-[5] h-[38%] w-[58%] bg-gradient-to-br from-black/72 via-black/32 to-transparent" />
          {isCenter && (
            <div className="pointer-events-none absolute inset-x-0 top-[47%] z-[5] h-[clamp(72px,8.5vw,128px)] -translate-y-1/2 bg-gradient-to-b from-transparent via-black/48 to-transparent" />
          )}

          {/* Service Logo Attribution across Visible Cards */}
          {showAttribution && (isCenter ? (
            <motion.div
              key={`logo-${item.id}`}
              initial={false}
              animate={{ opacity: 1, y: 0 }}
              className="pointer-events-none absolute left-[clamp(11px,1vw,18px)] top-[clamp(10px,0.95vw,16px)] z-10 flex items-center gap-2"
            >
              <ServiceAttribution
                item={item}
                studio={studio}
                studioClassName="h-[clamp(18px,1.55vw,28px)] w-[clamp(96px,7.6vw,150px)]"
                serviceClassName="h-[clamp(16px,1.45vw,26px)] w-auto max-w-[clamp(56px,5.2vw,96px)]"
                pillClassName="h-[clamp(18px,1.55vw,28px)] max-w-[clamp(96px,7.6vw,150px)]"
              />
            </motion.div>
          ) : abs === 1 ? (
            <div className="pointer-events-none absolute left-[clamp(8px,0.8vw,14px)] top-[clamp(8px,0.76vw,13px)] z-10 opacity-85">
              <ServiceAttribution
                item={item}
                studio={studio}
                studioClassName="h-[clamp(12px,1.05vw,18px)] w-[clamp(64px,5.4vw,96px)]"
                serviceClassName="h-[clamp(12px,1.05vw,18px)] w-auto max-w-[clamp(42px,3.6vw,64px)]"
                pillClassName="h-[clamp(12px,1.05vw,18px)] max-w-[clamp(64px,5.4vw,96px)]"
              />
            </div>
          ) : (
            <div
              className={cn(
                'pointer-events-none absolute top-[clamp(8px,0.76vw,13px)] z-10 opacity-75',
                isLeft ? 'right-[clamp(8px,0.76vw,13px)]' : 'left-[clamp(8px,0.76vw,13px)]',
              )}
            >
              <ServiceAttribution
                item={item}
                studio={studio}
                studioClassName="h-[clamp(10px,0.9vw,16px)] w-[clamp(52px,4.4vw,78px)]"
                serviceClassName="h-[clamp(10px,0.9vw,16px)] w-auto max-w-[clamp(34px,3vw,52px)]"
                pillClassName="h-[clamp(10px,0.9vw,16px)] max-w-[clamp(52px,4.4vw,78px)]"
              />
            </div>
          ))}

          {/* Centered Title Logo in the open middle focal zone */}
          {isCenter && (
            <motion.div
              key={`logo-center-${item.id}`}
              // No entrance tween: a card that slides in must arrive with its wordmark already on it, otherwise
              // the title reads as a late pop a beat after the artwork lands.
              initial={false}
              animate={{ opacity: 1, scale: 1 }}
              className="pointer-events-none absolute inset-x-[11%] top-[47%] z-10 flex h-[clamp(44px,5.2vw,84px)] -translate-y-1/2 items-center justify-center"
            >
              <TitleLockup
                title={item.title}
                logo={primaryLogo || art?.logo}
                logoFallbacks={[...(art?.logoCandidates ?? []), primaryLogo]}
                align="center"
                verticalAlign="center"
                fallbackClassName="text-[clamp(17px,1.55vw,28px)] font-bold leading-[1.08] tracking-tight"
              />
            </motion.div>
          )}

          {/* Clean Bottom Metadata Rail paired directly with the Progress Track */}
          {isCenter && smartMeta && (
            <motion.div
              key={`meta-${item.id}`}
              initial={false}
              animate={{ opacity: 1, y: 0 }}
              className="pointer-events-none absolute inset-x-[clamp(14px,1.45vw,26px)] bottom-[clamp(20px,1.75vw,29px)] z-10 flex items-baseline justify-between gap-4 text-[clamp(10.5px,0.78vw,14px)] tracking-wide tabular-nums [text-shadow:0_1px_8px_rgba(0,0,0,0.95)]"
            >
              <div className="flex min-w-0 flex-1 items-baseline gap-x-[0.5em] overflow-hidden">
                <span
                  className={cn(
                    'shrink-0 whitespace-nowrap',
                    smartMeta.kind === 'series' ? 'font-semibold text-white' : 'font-semibold text-white/92',
                  )}
                >
                  {smartMeta.code}
                </span>
                {smartMeta.subtitle && (
                  <>
                    <span className="shrink-0 text-white/40" aria-hidden="true">
                      ·
                    </span>
                    <span className="truncate font-medium text-white/82">{smartMeta.subtitle}</span>
                  </>
                )}
                {smartMeta.quality && (
                  <span className="hidden xl:inline-flex shrink-0 items-baseline gap-x-[0.5em] text-white/68">
                    <span className="text-white/35" aria-hidden="true">
                      ·
                    </span>
                    <span>{smartMeta.quality}</span>
                  </span>
                )}
              </div>

              {item.remaining && (
                <span className="shrink-0 whitespace-nowrap font-medium text-white/88">{item.remaining}</span>
              )}
            </motion.div>
          )}

          {/* Inner Smaller Flanking Card Title Logos (-1 and +1) */}
          {!isCenter && abs === 1 && (
            <div className="pointer-events-none absolute inset-x-[clamp(10px,1vw,18px)] bottom-[clamp(10px,1.1vw,18px)] z-10 flex h-[clamp(22px,2.3vw,38px)] max-w-[55%] items-end">
              <TitleLockup
                title={item.title}
                logo={primaryLogo || art?.logo}
                logoFallbacks={[...(art?.logoCandidates ?? []), primaryLogo]}
                align="left"
                className="opacity-92"
                fallbackClassName="text-[clamp(11px,0.95vw,17px)] text-white/95"
              />
            </div>
          )}

          {/* Outer Edge Flanking Card Title Logos (-2 and +2 visible inside edges) */}
          {!isCenter && abs === 2 && (
            <div
              className={cn(
                'pointer-events-none absolute bottom-[clamp(10px,1.1vw,18px)] z-10 flex h-[clamp(17px,1.75vw,28px)] w-[46%] items-end',
                isLeft ? 'right-[clamp(10px,0.95vw,16px)] justify-end' : 'left-[clamp(10px,0.95vw,16px)] justify-start',
              )}
            >
              <TitleLockup
                title={item.title}
                logo={primaryLogo || art?.logo}
                logoFallbacks={[...(art?.logoCandidates ?? []), primaryLogo]}
                align={isLeft ? 'right' : 'left'}
                className="opacity-85"
                fallbackClassName="truncate text-[clamp(10px,0.84vw,15px)] text-white/88"
              />
            </div>
          )}

          {/* Inset Floating Progress Capsule separated cleanly from the card perimeter border */}
          {isCenter && (
            <div
              className="pointer-events-none absolute inset-x-[clamp(14px,1.45vw,26px)] bottom-[clamp(10px,0.9vw,15px)] z-10 h-[clamp(3.5px,0.26vw,5px)] overflow-hidden rounded-full bg-black/60"
              style={{
                boxShadow: 'inset 0 0 0 1px var(--tv-glass-border, rgba(255, 255, 255, 0.18))',
              }}
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
            >
              <div
                className="tv-static-fill h-full overflow-hidden rounded-full"
                style={{ width: `${percent}%` }}
              />
            </div>
          )}
        </div>
      </button>
    </motion.div>
  )
})

function ContinueWatchingRowBase({
  items,
  activeIndex,
  rowFocused,
  quality,
  pressedIndex = null,
  revealed = true,
  sectionRef,
  registerRef,
  onSelect,
  onHover,
  onActivate,
}: ContinueWatchingRowProps) {
  const safeIndex = Math.max(0, Math.min(items.length - 1, activeIndex))

  return (
    <motion.section
      ref={sectionRef}
      aria-labelledby="continue-heading"
      initial={{ opacity: 0, y: 20 }}
      animate={{
        opacity: revealed ? 1 : 0.8,
        y: revealed ? 0 : 8,
      }}
      transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
      className="relative flex h-dvh w-full flex-col justify-center overflow-x-clip py-[6vh]"
    >
      {/* Centered Header matching Your Taste */}
      <div className="relative z-20 mb-[2.6vh] px-[5vw] text-center">
        <h2
          id="continue-heading"
          className="text-[clamp(18px,1.55vw,30px)] font-semibold tracking-tight text-white"
        >
          Continue Watching
        </h2>
        <p className="mt-0.5 text-[clamp(11px,0.8vw,15px)] text-white/55">
          Pick up where you left off · {safeIndex + 1} / {items.length}
        </p>
      </div>

      {/* 5-Card Expanding Hero-Slide Stage (wide centre card, narrower curved side cards) */}
      <div
        className="relative mx-auto h-[clamp(192px,21.5vw,356px)] w-full overflow-visible"
        style={{ perspective: '880px', perspectiveOrigin: '50% 78%' }}
      >
        {items.map((item, index) => Math.abs(signedOffset(index, safeIndex, items.length)) > 3 ? null : (
          <CarouselCard
            key={item.id}
            item={item}
            index={index}
            offset={signedOffset(index, safeIndex, items.length)}
            rowFocused={rowFocused}
            quality={quality}
            pressed={pressedIndex === index}
            revealed={revealed}
            registerRef={registerRef}
            onSelect={onSelect}
            onHover={onHover}
            onActivate={onActivate}
          />
        ))}
      </div>

      {/* Subtle Progress Dots with a static gradient fill */}
      {items.length > 1 && (
        <div className="mt-[2.6vh] flex items-center justify-center gap-1.5" aria-hidden="true">
          {items.map((item, idx) => {
            const active = idx === safeIndex
            return (
              <button
                key={item.id}
                type="button"
                tabIndex={-1}
                onClick={() => onSelect(idx)}
                className={cn(
                  'relative h-[clamp(4px,0.28vw,5.5px)] overflow-hidden rounded-full transition-all duration-300',
                  active ? 'w-[clamp(20px,1.65vw,32px)]' : 'w-[clamp(5px,0.34vw,6.5px)] bg-white/25 hover:bg-white/45',
                )}
              >
                {active && <span className="tv-static-fill absolute inset-0 rounded-full" />}
              </button>
            )
          })}
        </div>
      )}
    </motion.section>
  )
}

export const ContinueWatchingRow = memo(ContinueWatchingRowBase)
