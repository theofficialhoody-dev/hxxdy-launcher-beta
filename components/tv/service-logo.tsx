'use client'

import { useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { services, type ServiceId } from '@/lib/launcher-data'
import { useTrimmedLogo } from '@/lib/logo-trim'
import { analyzeLogoStyle, type LogoStyle } from '@/lib/logo-luminance'
import { useWhitenedLogo } from '@/lib/logo-white'
import { studioMarkIsWhite, type StudioMark } from '@/lib/studio-logo'
import { secureLogoUrl, useLogoSources } from '@/lib/logo-resolver'

type LogoProps = { id?: ServiceId; icon?: string; className?: string }

export function ServiceLogo({ id, icon, className }: LogoProps) {
  const service = id ? services[id] : undefined
  const src = secureLogoUrl(service?.logo || icon) || '/placeholder.svg'
  // Same trim as the wordmarks: these marks are height-fixed with `w-auto`, so baked-in padding is exactly
  // what makes one badge look smaller than the next.
  const trimmed = useTrimmedLogo(src)
  const imageSrc = trimmed ?? src
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  if (failedSrc === imageSrc) return null
  return (
    // eslint-disable-next-line @next/next/no-img-element -- local SVG marks with varying aspect ratios
    <img
      src={imageSrc}
      alt=""
      aria-hidden="true"
      draggable={false}
      decoding="async"
      onLoad={(event) => {
        // A 0x0/1x1 file is a miss, not art: fall back instead of leaving a white square.
        if (event.currentTarget.naturalWidth <= 1) setFailedSrc(imageSrc)
      }}
      onError={() => setFailedSrc(imageSrc)}
      className={cn('object-contain object-left', service?.mono && 'brightness-0 invert', className)}
    />
  )
}

/**
 * Clean text pill for a confirmed logo miss. Used instead of a broken image, a white square, or a title
 * printed where a studio/network mark belongs.
 */
export function MarkPill({ label, className }: { label: string; className?: string }) {
  return (
    <span
      className={cn(
        'mr-auto inline-flex max-w-full items-center justify-start truncate rounded-full bg-black/55 px-[0.55em] py-[0.18em] text-left text-[clamp(7px,0.55vw,11px)] font-medium uppercase tracking-[0.12em] text-[var(--theme-text-muted,rgba(255,255,255,0.72))]',
        className,
      )}
      title={label}
    >
      {label}
    </span>
  )
}

/**
 * The studio that made the title, drawn where the playing app's icon used to sit. Same rule as the title
 * wordmarks, applied to the parts that need it:
 *  - a monochrome black mark is flattened to white with a CSS filter (crisp, cached, no work);
 *  - any other dark ink - including a dark brand blue - is lifted toward white per pixel, so the mark
 *    keeps its hue and internal detail but reads on the launcher's dark art;
 *  - a mark with real white ink (white type on a black plate) is left exactly as it is.
 * The mark is drawn as just the logo in cards: no pill or capsule, flush-left inside its fixed-width
 * box, with a natural dark grounding shadow (never a white glow). Authored-colour marks keep 100% of
 * their pixels; the hero adds its own capsule around it.
 * Trimmed like a title wordmark: transparent padding baked into the file must not shrink the mark inside
 * its fixed width/height box. If trimming fails, the original URL is kept.
 */
export function StudioLogo({ mark, className }: { mark: StudioMark; className?: string }) {
  const resolved = useLogoSources(
    `studio:${mark.name}`,
    [mark?.logo, ...(mark?.logoFallbacks ?? [])],
    2500,
  )
  const logoSrc = resolved.url
  const activeUrlRef = useRef(logoSrc)
  activeUrlRef.current = logoSrc
  const imageRef = useRef<HTMLImageElement | null>(null)
  const [analysis, setAnalysis] = useState<{ url: string; style: LogoStyle } | null>(null)
  // Curated marks that read only in white (including Focus Features) skip both probes and flatten to a
  // soft-white silhouette, avoiding a dark mark flashing before pixel processing can finish.
  const forceWhite = studioMarkIsWhite(mark?.name)
  useEffect(() => {
    if (!logoSrc || forceWhite) {
      setAnalysis(null)
      return
    }
    let cancelled = false
    activeUrlRef.current = logoSrc
    setAnalysis((current) => (current?.url === logoSrc ? current : null))
    const analyze = (image: HTMLImageElement | null) => {
      void analyzeLogoStyle(image, logoSrc).then((style) => {
        if (cancelled || activeUrlRef.current !== logoSrc) return
        setAnalysis({ url: logoSrc, style })
      })
    }
    const image = imageRef.current
    if (image?.complete && image.naturalWidth > 1) analyze(image)
    else analyze(null)
    return () => {
      cancelled = true
      if (activeUrlRef.current === logoSrc) activeUrlRef.current = ''
    }
  }, [logoSrc, forceWhite])

  const style = analysis?.url === logoSrc ? analysis.style : 'normal'
  const monochromeDark = style === 'monochrome-dark'
  const knockoutDark = style === 'knockout-dark'
  // Authored marks (normal, two-tone, knockout) keep 100% of their pixels; only a true dark brand
  // colour is lifted toward white, and only a true monochrome mark is flattened.
  const authored = !forceWhite && (style === 'normal' || style === 'two-tone-dark-accent' || knockoutDark)
  const whitened = useWhitenedLogo(forceWhite || monochromeDark || authored ? null : logoSrc)
  const shouldInvert = forceWhite || monochromeDark
  const recoloured = forceWhite ? logoSrc : (whitened.logo ?? logoSrc)
  const trimmed = useTrimmedLogo(recoloured ?? undefined)
  const imageSrc = trimmed ?? recoloured
  if (!logoSrc || !imageSrc) return <MarkPill label={mark.name} className={className} />
  return (
    // eslint-disable-next-line @next/next/no-img-element -- local or Commons SVG wordmark
    <img
      ref={imageRef}
      src={imageSrc}
      alt=""
      aria-hidden="true"
      draggable={false}
      decoding="async"
      onLoad={(event) => {
        if (event.currentTarget.naturalWidth <= 1) {
          resolved.onError()
          return
        }
        resolved.onLoad()
        if (forceWhite) return
        const image = imageRef.current
        if (!image) return
        void analyzeLogoStyle(image, logoSrc).then((nextStyle) => {
          if (activeUrlRef.current === logoSrc) setAnalysis({ url: logoSrc, style: nextStyle })
        })
      }}
      onError={resolved.onError}
      className={cn(
        'block shrink-0 object-contain object-left transition-opacity duration-200',
        className,
      )}
      style={{
        // An SVG with no intrinsic width can collapse next to `w-auto`; keep a sliver. Natural dark shadows
        // ground the mark on bright and dark art without any white rim glow.
        minWidth: '1.2em',
        maxHeight: '100%',
        filter: shouldInvert
          ? 'brightness(0) invert(0.92) drop-shadow(0 1px 2px rgba(0, 0, 0, 0.90)) drop-shadow(0 3px 10px rgba(0, 0, 0, 0.72))'
          : 'drop-shadow(0 1px 2px rgba(0,0,0,0.92)) drop-shadow(0 2px 6px rgba(0,0,0,0.75))',
      }}
    />
  )
}

export function ServiceBadge({
  id,
  name,
  icon,
  withName = false,
  className,
  iconClassName,
}: {
  id?: ServiceId
  name?: string
  icon?: string
  withName?: boolean
  className?: string
  iconClassName?: string
}) {
  const label = (id ? services[id]?.name : undefined) ?? name ?? ''
  if (!id && !icon && !label) return null
  return (
    <span
      className={cn(
        'inline-flex items-center gap-[0.45em] rounded-full px-[0.6em] py-[0.35em]',
        className,
      )}
      style={{
        backgroundColor: 'var(--tv-surface, rgba(0,0,0,0.55))',
        boxShadow: 'inset 0 0 0 1px var(--tv-glass-border, rgba(255,255,255,0.16))',
      }}
    >
      {(id || icon) && <ServiceLogo id={id} icon={icon} className={cn('h-[1.1em] w-auto max-w-[3.2em]', iconClassName)} />}
      {withName ? (
        <span className="font-medium text-white/90">{label}</span>
      ) : (
        <span className="sr-only">{`Opens in ${label}`}</span>
      )}
    </span>
  )
}
