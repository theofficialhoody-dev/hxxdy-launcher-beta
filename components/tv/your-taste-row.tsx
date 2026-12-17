'use client'

import Image from 'next/image'
import { Star } from 'lucide-react'
import { memo, useMemo, type Ref } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { cn, signedOffset } from '@/lib/utils'
import { services, type TasteItem } from '@/lib/launcher-data'
import { MarkPill, ServiceLogo, StudioLogo } from './service-logo'
import { TitleLockup } from './title-lockup'
import { useStudioMark } from '@/lib/studio-logo'
import { cardBackdropUrl, useArtwork, useImageFallback } from '@/lib/artwork'

type YourTasteRowProps = {
  items: TasteItem[]
  activeIndex: number
  rowFocused: boolean
  pressedIndex?: number | null
  revealed?: boolean
  sectionRef: Ref<HTMLElement>
  registerRef: (index: number) => (el: HTMLElement | null) => void
  onSelect: (index: number) => void
  onHover: (index: number) => void
  onActivate: (index: number) => void
}

type TasteCardProps = {
  item: TasteItem
  index: number
  offset: number
  rowFocused: boolean
  pressed: boolean
  revealed: boolean
  registerRef: (index: number) => (el: HTMLElement | null) => void
  onSelect: (index: number) => void
  onHover: (index: number) => void
  onActivate: (index: number) => void
}

function TasteServiceMark({
  item,
  className,
  studioClassName,
}: {
  item: TasteItem
  className?: string
  studioClassName?: string
}) {
  // The title always travels with the id: a key that resolves to nothing gets a second chance through the
  // Cinemeta title search, which is what rescues a TMDB id Wikidata has not linked yet.
  const studio = useStudioMark(
    item.studioKey,
    item.title,
    item.mediaType ?? artworkKind(item.studioKey),
    item.year,
  )
  if (studio) return <StudioLogo mark={studio} className={studioClassName ?? className} />
  // Pending: no mark yet, so show nothing. A bare title in this slot read as a failed logo.
  if (studio === undefined) return null
  // Confirmed miss: a real service mark when the pick has one, otherwise a clean NUVIO pill.
  if (item.serviceIcon && !/nuvio|com\.nuvio\.tv/i.test(item.serviceIcon)) {
    return <ServiceLogo icon={item.serviceIcon} className={className} />
  }
  if (!item.serviceIcon && item.service && String(item.service) !== 'com.nuvio.tv') {
    return <ServiceLogo id={item.service} className={className} />
  }
  return <MarkPill label="NUVIO" className={className} />
}

function artworkKind(studioKey?: string | null): 'movie' | 'series' | undefined {
  const prefix = studioKey?.split(':')[0]
  return prefix === 'movie' || prefix === 'series' ? prefix : undefined
}

const TasteDeckCard = memo(function TasteDeckCard({
  item,
  index,
  offset,
  rowFocused,
  pressed,
  revealed,
  registerRef,
  onSelect,
  onHover,
  onActivate,
}: TasteCardProps) {
  const abs = Math.abs(offset)
  // Extra artwork (Fanart.tv / TMDB / TheTVDB) for this card's wordmark.
  const art = useArtwork(
    abs <= 2 ? item.studioKey : null,
    item.mediaType ?? artworkKind(item.studioKey),
    abs <= 2 ? item.title : undefined,
    item.logo,
    item.year,
  )
  const hasClearLogo = Boolean(item.logo || art?.logo)
  const imageFallback = useImageFallback(
    // With a ClearLogo on the card, textless keyed artwork (TMDB/Fanart/TVDB) ranks ahead of the
    // Cinemeta/Metahub default poster, which often has the title burned in. Before the keyed set
    // resolves, the existing poster still paints first.
    (hasClearLogo
      ? [...(art?.backdropCandidates ?? []), item.backdrop, item.image]
      : [item.image, item.backdrop, ...(art?.backdropCandidates ?? [])]
    ).map((source) => cardBackdropUrl(source)),
  )
  // One stable ref per card, as in the reference: a fresh closure every render makes React detach and
  // re-attach the node (`null` then the element) on each pass, which is the ref churn the memo removes.
  const cardRef = useMemo(() => registerRef(index), [registerRef, index])

  const isCenter = offset === 0
  const isLeft = offset < 0
  const focused = isCenter && (rowFocused || pressed)
  const serviceName = (item.service && services[item.service]?.name) || 'Stream'

  const strideMap: Record<number, number> = revealed
    ? { 0: 0, 1: 103, 2: 204, 3: 306 }
    : { 0: 0, 1: 82, 2: 164, 3: 248 }

  const sign = offset === 0 ? 0 : offset < 0 ? -1 : 1
  const xPercent = `${sign * (strideMap[abs] ?? 306)}%`

  const rotateYMap: Record<number, number> = { 0: 0, 1: 16, 2: 28, 3: 36 }
  const rotateY = offset === 0 ? 0 : offset < 0 ? rotateYMap[abs] ?? 36 : -(rotateYMap[abs] ?? 36)

  const transformOrigin = offset === 0 ? '50% 50%' : isLeft ? '100% 50%' : '0% 50%'
  const scale = isCenter ? (focused ? 1.05 : 1.02) : 0.96
  const opacity = abs === 0 ? 1 : abs === 1 ? (revealed ? 0.96 : 0.7) : abs === 2 ? (revealed ? 0.9 : 0.45) : 0
  const zIndex = abs === 0 ? 30 : abs === 1 ? 20 : abs === 2 ? 10 : 1

  return (
    <motion.div
      initial={{
        x: xPercent,
        rotateY,
        scale: scale * 0.95,
        opacity: 0,
      }}
      animate={{
        x: xPercent,
        y: revealed ? 0 : 10,
        rotateY,
        scale,
        opacity,
      }}
      transition={{
        type: 'spring',
        stiffness: 215,
        damping: 25,
        mass: 0.92,
      }}
      style={{ zIndex, transformOrigin }}
      className={cn(
        // The reference's own promotion: every mounted card, all the time. Do NOT gate this on `rowFocused`
        // to chase jank - the spring is the user's animation and it stays exactly as authored.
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
            ? `Play ${item.title} (${item.genre}, ${item.year}) on ${serviceName}`
            : `Select ${item.title}`
        }
        className={cn(
          'group relative block w-[clamp(145px,20.2vw,340px)] isolate text-left outline-none transition-opacity duration-300 ease-out',
          focused && 'opacity-100',
          rowFocused && !isCenter && 'opacity-80',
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
                '--tv-halo-blur': '13px',
                borderRadius: 'clamp(16px,1.5vw,26px)',
              } as React.CSSProperties
            }
          />
        )}
        {focused && (
          <span
            aria-hidden="true"
            className="tv-conic-border"
            style={{ borderRadius: 'clamp(16px,1.5vw,26px)' } as React.CSSProperties}
          />
        )}
        <div
          className="relative z-10 aspect-[3/4] w-full overflow-hidden rounded-[clamp(16px,1.5vw,26px)] isolate"
          style={{
            transform: 'translateZ(0)',
            backgroundColor: 'var(--tv-bg, #0a0a0a)',
            boxShadow: focused
              ? 'inset 0 1px 0 rgba(255,255,255,0.18), inset 0 0 0 1px var(--tv-glass-border, rgba(255,255,255,0.24)), 0 16px 28px -10px rgba(0,0,0,0.92)'
              : isCenter
                ? 'inset 0 1px 0 rgba(255,255,255,0.12), inset 0 0 0 1px var(--tv-glass-border, rgba(255,255,255,0.2)), 0 12px 24px -10px rgba(0,0,0,0.86)'
                : 'inset 0 0 0 1px var(--tv-glass-border, rgba(255,255,255,0.12)), 0 10px 20px -10px rgba(0,0,0,0.78)',
          }}
        >
          <Image
            src={imageFallback.src}
            alt={item.title}
            fill
            loading="eager"
            decoding="async"
            sizes="(min-width: 1024px) 21vw, 220px"
            referrerPolicy="no-referrer"
            onError={imageFallback.onError}
            className={cn(
              'object-cover transition-transform duration-500 ease-out',
              focused ? 'scale-[1.05]' : 'scale-100',
            )}
          />

          {/* Background-aware scrims: darker bottom wordmark vignette plus a top-left studio badge
              scrim keep bright artwork from washing out logos without any artificial white glow. */}
          <div
            className={cn(
              'pointer-events-none absolute inset-0 transition-opacity duration-300',
              isCenter
                ? 'bg-gradient-to-t from-black/92 via-black/48 to-black/38 opacity-100'
                : 'bg-gradient-to-t from-black/78 via-black/24 to-black/16 opacity-90 bg-black/[0.06] group-hover:bg-transparent',
            )}
          />
          <div className="pointer-events-none absolute left-0 top-0 z-[5] h-[34%] w-[58%] bg-gradient-to-br from-black/72 via-black/32 to-transparent" />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[5] h-[38%] bg-gradient-to-t from-black/46 via-black/18 to-transparent" />

          {/* Quiet Service Attribution across Visible Posters */}
          {isCenter ? (
            <div className="pointer-events-none absolute left-[clamp(10px,0.95vw,16px)] top-[clamp(10px,0.95vw,16px)] z-10">
              <TasteServiceMark
                item={item}
                className="h-[clamp(13px,1.15vw,20px)] w-auto max-w-[clamp(44px,3.8vw,68px)] opacity-92"
                studioClassName="h-[clamp(13px,1.15vw,20px)] w-[clamp(70px,5.8vw,104px)] opacity-92"
              />
            </div>
          ) : abs === 1 ? (
            <div className="pointer-events-none absolute left-[clamp(9px,0.85vw,15px)] top-[clamp(9px,0.85vw,15px)] z-10">
              <TasteServiceMark
                item={item}
                className="h-[clamp(11px,0.98vw,17px)] w-auto max-w-[clamp(36px,3.2vw,56px)] opacity-80"
                studioClassName="h-[clamp(11px,0.98vw,17px)] w-[clamp(58px,4.8vw,86px)] opacity-80"
              />
            </div>
          ) : (
            <div
              className={cn(
                'pointer-events-none absolute top-[clamp(9px,0.85vw,15px)] z-10',
                isLeft ? 'right-[clamp(9px,0.85vw,15px)]' : 'left-[clamp(9px,0.85vw,15px)]',
              )}
            >
              <TasteServiceMark
                item={item}
                className="h-[clamp(10px,0.86vw,15px)] w-auto max-w-[clamp(32px,2.8vw,48px)] opacity-75"
                studioClassName="h-[clamp(10px,0.86vw,15px)] w-[clamp(50px,4vw,72px)] opacity-75"
              />
            </div>
          )}

          {/* Wordmark box: bounded by inset-x and a max height, `object-contain` keeps any aspect intact. */}
          {abs <= 1 ? (
            <div
              className={cn(
                'pointer-events-none absolute inset-x-[7%] bottom-[clamp(14px,1.5vw,26px)] z-10 flex items-end justify-center transition-transform duration-300',
                isCenter ? 'h-[clamp(54px,6.4vw,104px)] scale-100' : 'h-[clamp(38px,4.6vw,74px)] scale-95',
              )}
            >
              <TitleLockup
                title={item.title}
                logo={item.logo || art?.logo}
                logoFallbacks={[...(art?.logoCandidates ?? []), item.logo]}
                logoIsAlpha={item.logo ? item.logoIsAlpha : art?.logo ? true : item.logoIsAlpha}
                align="center"
                className={cn('transition-opacity duration-300', isCenter ? 'opacity-100' : 'opacity-82')}
                fallbackClassName={
                  isCenter ? 'text-[clamp(14px,1.25vw,22px)]' : 'text-[clamp(11px,0.95vw,17px)] opacity-85'
                }
              />
            </div>
          ) : (
            <div
              className={cn(
                'pointer-events-none absolute bottom-[clamp(12px,1.2vw,20px)] z-10 flex h-[clamp(20px,2.1vw,34px)] w-[42%] items-end',
                isLeft ? 'right-[clamp(10px,0.95vw,16px)] justify-end' : 'left-[clamp(10px,0.95vw,16px)] justify-start',
              )}
            >
              <TitleLockup
                title={item.title}
                logo={item.logo || art?.logo}
                logoFallbacks={[...(art?.logoCandidates ?? []), item.logo]}
                logoIsAlpha={item.logo ? item.logoIsAlpha : art?.logo ? true : item.logoIsAlpha}
                align={isLeft ? 'right' : 'left'}
                className="opacity-78"
                fallbackClassName="truncate text-[clamp(10px,0.8vw,14px)] opacity-80"
              />
            </div>
          )}
        </div>
      </button>
    </motion.div>
  )
})

function YourTasteRowBase({
  items,
  activeIndex,
  rowFocused,
  pressedIndex = null,
  revealed = true,
  sectionRef,
  registerRef,
  onSelect,
  onHover,
  onActivate,
}: YourTasteRowProps) {
  const safeIndex = Math.max(0, Math.min(items.length - 1, activeIndex))
  const activeItem = items[safeIndex]

  // The pedestal names whatever mark it shows, so a studio card does not read "SYNCOPY Nuvio".
  const activeStudio = useStudioMark(
    activeItem?.studioKey,
    activeItem?.title,
    activeItem?.mediaType ?? artworkKind(activeItem?.studioKey),
    activeItem?.year,
  )
  const activeAttribution = activeStudio?.name ?? ''

  return (
    <motion.section
      ref={sectionRef}
      aria-labelledby="your-taste-heading"
      initial={{ opacity: 0, y: 24 }}
      animate={{
        opacity: revealed ? 1 : 0.72,
        y: revealed ? 0 : 12,
      }}
      transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
      // Same total padding as the other bands (12vh), split unevenly so `justify-center` sits the whole
      // section 4vh lower: the heading was level with the nav pills. Symmetric padding put it back there.
      className="relative flex h-dvh w-full flex-col justify-center overflow-x-clip pt-[10vh] pb-[2vh]"
    >
      {/* Clean Anchored Section Header */}
      <div className="relative z-10 mb-[2.2vh] px-[5vw] text-center">
        <h2
          id="your-taste-heading"
          className="text-[clamp(18px,1.55vw,30px)] font-semibold tracking-tight text-white [text-shadow:0_2px_10px_rgba(0,0,0,0.65)]"
        >
          Your Taste
        </h2>
        <p className="mt-0.5 text-[clamp(11px,0.8vw,15px)] text-white/55">
          {rowFocused
            ? `Curated picks matched to what you watch · ${safeIndex + 1} / ${items.length}`
            : 'Curated picks matched to what you watch'}
        </p>
      </div>

      {/* Edge-to-Edge 5-Card 3D Concave Cylindrical Panoramic Stage */}
      <div
        className="relative z-10 mx-auto h-[clamp(200px,27.5vw,450px)] w-full overflow-visible"
        style={{ perspective: '950px', perspectiveOrigin: '50% 50%' }}
      >
        {items.map((item, index) => Math.abs(signedOffset(index, safeIndex, items.length)) > 3 ? null : (
          <TasteDeckCard
            key={item.id}
            item={item}
            index={index}
            offset={signedOffset(index, safeIndex, items.length)}
            rowFocused={rowFocused}
            pressed={pressedIndex === index}
            revealed={revealed}
            registerRef={registerRef}
            onSelect={onSelect}
            onHover={onHover}
            onActivate={onActivate}
          />
        ))}
      </div>

      {/* Minimal Dot Indicators with a static gradient fill */}
      {items.length > 1 && (
        <div className="relative z-10 mt-[1.8vh] flex items-center justify-center gap-1.5" aria-hidden="true">
          {items.map((item, idx) => {
            const active = idx === safeIndex
            return (
              <button
                key={item.id}
                type="button"
                tabIndex={-1}
                onClick={() => onSelect(idx)}
                className={cn(
                  'relative h-[clamp(4px,0.3vw,6px)] overflow-hidden rounded-full transition-all duration-300',
                  active ? 'w-[clamp(22px,1.8vw,34px)]' : 'w-[clamp(5px,0.38vw,7px)] bg-white/25 hover:bg-white/45',
                )}
              >
                {active && <span className="tv-static-fill absolute inset-0 rounded-full" />}
              </button>
            )
          })}
        </div>
      )}

      {/* Dedicated Immersive List Spotlight Pedestal directly beneath the selected card */}
      <div className="relative z-10 mt-[1.8vh] h-[clamp(96px,12vh,140px)] px-[5vw] text-center">
        {rowFocused && activeItem && (
          <AnimatePresence mode="wait">
            <motion.div
              key={activeItem.id}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
              className="mx-auto flex max-w-[clamp(480px,62vw,880px)] flex-col items-center"
            >
              <h3 className="text-balance text-[clamp(24px,2.25vw,40px)] font-bold leading-[1.08] tracking-[-0.02em] text-white [text-shadow:0_4px_20px_rgba(0,0,0,0.92)]">
                {activeItem.title}
              </h3>

              <div className="mt-1.5 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-[clamp(11.5px,0.85vw,15px)] font-medium text-white/78 [text-shadow:0_1px_8px_rgba(0,0,0,0.9)]">
                <span className="inline-flex items-center gap-1.5 text-white/92" aria-label={activeAttribution || undefined}>
                  <TasteServiceMark
                    item={activeItem}
                    className="h-[clamp(11px,0.88vw,15px)] w-auto max-w-[clamp(34px,2.8vw,48px)]"
                    studioClassName="h-[clamp(11px,0.88vw,15px)] w-[clamp(56px,4.6vw,84px)]"
                  />
                </span>
                <span className="text-white/35" aria-hidden="true">·</span>
                <span className="tabular-nums">{activeItem.year}</span>
                <span className="text-white/35" aria-hidden="true">·</span>
                <span>{activeItem.genre}</span>
                <span className="text-white/35" aria-hidden="true">·</span>
                <span className="tabular-nums">{activeItem.duration}</span>
                <span className="text-white/35" aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 tabular-nums text-white/92">
                  <Star className="size-[0.92em] fill-amber-400 text-amber-400" aria-hidden="true" />
                  <span>{activeItem.rating}</span>
                </span>
              </div>

              <p className="mt-1.5 line-clamp-2 max-w-[58ch] text-pretty text-[clamp(11px,0.82vw,14.5px)] leading-snug text-white/66 [text-shadow:0_1px_10px_rgba(0,0,0,0.9)]">
                {activeItem.synopsis}
              </p>
            </motion.div>
          </AnimatePresence>
        )}
      </div>
    </motion.section>
  )
}

export const YourTasteRow = memo(YourTasteRowBase)
