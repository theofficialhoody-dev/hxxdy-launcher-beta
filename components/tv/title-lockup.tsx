'use client'

import { useState } from 'react'
import { cn } from '@/lib/utils'
import { useLogoIsDark, useLogoStyle } from '@/lib/logo-luminance'
import { useTrimmedLogo } from '@/lib/logo-trim'
import { useLogoSources } from '@/lib/logo-resolver'

type TitleLockupProps = {
  title: string
  logo?: string
  logoFallbacks?: Array<string | undefined>
  logoIsAlpha?: boolean
  align?: 'left' | 'center' | 'right'
  /** `bottom` sits the wordmark on its box baseline; `center` centres it vertically (card focal zone). */
  verticalAlign?: 'center' | 'bottom'
  className?: string
  fallbackClassName?: string
}

export function TitleLockup({
  title,
  logo,
  logoFallbacks,
  logoIsAlpha,
  align = 'center',
  verticalAlign = 'bottom',
  className,
  fallbackClassName,
}: TitleLockupProps) {
  const resolved = useLogoSources(`title:${title}`, [logo, ...(logoFallbacks ?? [])])
  const source = resolved.url
  // Every remote logo source (Metahub/TMDB/Fanart/TVDB) is transparent artwork, even when its URL has
  // no file extension. Treating those as opaque painted them through the white mask and lost the
  // authored colours (Toy Story 5's yellow/blue, Scooby-Doo's purple/orange). Only bundled opaque art
  // keeps the mask path, and it sets `logoIsAlpha: false` explicitly.
  const isRemote = /^https?:/i.test(source ?? '')
  const looksAlpha = !!source && (isRemote || /\.(svg|png)(\?|#|$)/i.test(source))
  const isAlpha = !!source && (logoIsAlpha ?? looksAlpha)
  const probeSource = isAlpha ? source ?? undefined : undefined
  const dark = useLogoIsDark(probeSource)
  const logoStyle = useLogoStyle(probeSource)
  // Enclosed knockout badges keep their authored dark plate and transparent cutout; inverting them
  // would paint a solid white block over the lettering. Authored two-tone and vibrant logos keep their
  // colours too; only a true monochrome-dark mark is flattened.
  const knockoutDark = isAlpha && logoStyle === 'knockout-dark'
  const flattenDark =
    isAlpha &&
    !knockoutDark &&
    (logoStyle === 'monochrome-dark' || (dark && logoStyle !== 'two-tone-dark-accent'))
  // Transparent padding in the file is what made one card's wordmark read smaller than its neighbours in
  // the same fixed band, so the card strips it exactly like the hero does. Falls back to the original.
  const trimmed = useTrimmedLogo(source ?? undefined)
  const [untrimmedSource, setUntrimmedSource] = useState<string | null>(null)
  const isTrimmed = !!source && !!trimmed && trimmed !== source && untrimmedSource !== source
  const logoSrc = source ? (isTrimmed ? trimmed : source) : null

  if (!logoSrc) {
    return (
      <p
        className={cn(
          'line-clamp-2 font-semibold leading-[1.12] tracking-tight text-white [text-shadow:0_2px_10px_rgba(0,0,0,0.92)]',
          align === 'left' && 'text-left',
          align === 'center' && 'text-center',
          align === 'right' && 'text-right',
          fallbackClassName,
        )}
      >
        {title}
      </p>
    )
  }

  const objectPos =
    verticalAlign === 'center'
      ? align === 'left'
        ? 'object-left'
        : align === 'right'
          ? 'object-right'
          : 'object-center'
      : align === 'left'
        ? 'object-left-bottom'
        : align === 'right'
          ? 'object-right-bottom'
          : 'object-bottom'
  const maskPos =
    verticalAlign === 'center'
      ? align === 'left'
        ? 'left center'
        : align === 'right'
          ? 'right center'
          : 'center center'
      : align === 'left'
        ? 'left bottom'
        : align === 'right'
          ? 'right bottom'
          : 'center bottom'

  if (isAlpha) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- local artwork title wordmarks
      <img
        src={logoSrc}
        alt=""
        draggable={false}
        decoding="async"
        onLoad={(event) => {
          if (event.currentTarget.naturalWidth <= 1) {
            if (isTrimmed && source) setUntrimmedSource(source)
            else resolved.onError()
            return
          }
          resolved.onLoad()
        }}
        onError={() => {
          if (isTrimmed && source) setUntrimmedSource(source)
          else resolved.onError()
        }}
        style={{
          filter: flattenDark
            ? 'brightness(0) invert(0.92) drop-shadow(0 1px 2px rgba(0, 0, 0, 0.90)) drop-shadow(0 3px 10px rgba(0, 0, 0, 0.72))'
            : 'drop-shadow(0 2px 6px rgba(0, 0, 0, 0.78))',
        }}
        className={cn(
          'size-full object-contain',
          objectPos,
          className,
        )}
      />
    )
  }

  return (
    <>
      {/* Detect load failures for the CSS-mask path without changing its rendered layout. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={logoSrc}
        alt=""
        aria-hidden="true"
        className="hidden"
        onLoad={(event) => {
          if (event.currentTarget.naturalWidth <= 1) {
            if (isTrimmed && source) setUntrimmedSource(source)
            else resolved.onError()
            return
          }
          resolved.onLoad()
        }}
        onError={() => {
          if (isTrimmed && source) setUntrimmedSource(source)
          else resolved.onError()
        }}
      />
      <span
        aria-hidden="true"
        className={cn('block size-full brightness-125', className)}
        style={{
          backgroundImage: `url(${logoSrc})`,
          backgroundSize: 'contain',
          backgroundPosition: maskPos,
          backgroundRepeat: 'no-repeat',
          maskImage: `url(${logoSrc})`,
          WebkitMaskImage: `url(${logoSrc})`,
          maskMode: 'luminance',
          maskSize: 'contain',
          WebkitMaskSize: 'contain',
          maskRepeat: 'no-repeat',
          WebkitMaskRepeat: 'no-repeat',
          maskPosition: maskPos,
          WebkitMaskPosition: maskPos,
        }}
      />
    </>
  )
}
