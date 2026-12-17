'use client'

import { useEffect, useRef, useState } from 'react'

const CACHE_PREFIX = 'resolved_logo_v2_'
const CACHE_INDEX_KEY = `${CACHE_PREFIX}index`
const CACHE_LIMIT = 500
const IMAGE_TIMEOUT_MS = 2500
const TMDB_IMAGE_ORIGINAL = 'https://image.tmdb.org/t/p/original'
const CACHE_WRITE_DEBOUNCE_MS = 100

export type CachedLogoCandidates = {
  candidates: string[]
  imdbId?: string
  kind?: 'movie' | 'series'
  expiresAt: number
}

const pendingCacheWrites = new Map<string, string>()
let cacheWriteTimer: number | null = null
let idleWriteHandle: number | null = null

export function secureLogoUrl(url?: string | null): string | null {
  if (!url) return null
  const value = url.trim()
  if (!value) return null
  if (/^http:\/\//i.test(value)) return value.replace(/^http:\/\//i, 'https://')
  if (/^https:\/\//i.test(value)) return value
  if (value.startsWith('//')) return `https:${value}`
  if (/^\/(studios|assets|brands|logos|artwork|placeholder)\//i.test(value)) return value
  if (value.startsWith('/') || /^[^/]+\.(?:png|jpe?g|webp|svg)(?:[?#]|$)/i.test(value)) {
    return tmdbLogoUrl(value)
  }
  return value
}

export function tmdbLogoUrl(path?: string | null, size: 'original' | 'w500' = 'original'): string | null {
  if (!path) return null
  const value = path.trim()
  if (!value) return null
  const absoluteTmdbPath = /^https?:\/\/image\.tmdb\.org\/t\/p\/[^/]+\/(.+)$/i.exec(value)?.[1]
  if (/^https?:\/\//i.test(value) && !absoluteTmdbPath) return secureLogoUrl(value)
  const imagePath = absoluteTmdbPath ?? value
  const imageSize = /\.svg(?:$|[?#])/i.test(imagePath) ? 'original' : size
  const base = imageSize === 'original' ? TMDB_IMAGE_ORIGINAL : `https://image.tmdb.org/t/p/${imageSize}`
  return `${base}/${imagePath.replace(/^\/+/, '')}`
}

function cacheKey(key: string) {
  return `${CACHE_PREFIX}${encodeURIComponent(key)}`
}

function readIndex(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(CACHE_INDEX_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === 'string') : []
  } catch {
    return []
  }
}

function readResolved(key: string, candidates: string[]): string | null {
  try {
    const cached = window.localStorage.getItem(cacheKey(key))
    return cached && candidates.includes(cached) ? cached : null
  } catch {
    return null
  }
}

function scheduleCacheWrite(key: string, value: string) {
  pendingCacheWrites.set(cacheKey(key), value)
  if (cacheWriteTimer) window.clearTimeout(cacheWriteTimer)
  if (idleWriteHandle !== null && typeof window.cancelIdleCallback === 'function') {
    window.cancelIdleCallback(idleWriteHandle)
    idleWriteHandle = null
  }
  cacheWriteTimer = window.setTimeout(() => {
    cacheWriteTimer = null
    const flush = () => {
      idleWriteHandle = null
      const writes = [...pendingCacheWrites.entries()]
      pendingCacheWrites.clear()
      try {
        const index = readIndex()
        for (const [storageKey, nextValue] of writes) {
          const nextIndex = index.filter((entry) => entry !== storageKey)
          nextIndex.push(storageKey)
          while (nextIndex.length > CACHE_LIMIT) {
            const oldest = nextIndex.shift()
            if (oldest) window.localStorage.removeItem(oldest)
          }
          index.splice(0, index.length, ...nextIndex)
          window.localStorage.setItem(storageKey, nextValue)
        }
        window.localStorage.setItem(CACHE_INDEX_KEY, JSON.stringify(index))
      } catch {
        // The active candidate remains usable if storage is unavailable or full.
      }
    }

    if (typeof window.requestIdleCallback === 'function') {
      idleWriteHandle = window.requestIdleCallback(flush, { timeout: 750 })
    } else {
      flush()
    }
  }, CACHE_WRITE_DEBOUNCE_MS)
}

export function readLogoCandidates(key: string): CachedLogoCandidates | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(cacheKey(`lookup:${key}`))
    if (!raw) return null
    const parsed = JSON.parse(raw) as CachedLogoCandidates
    if (!Array.isArray(parsed.candidates) || typeof parsed.expiresAt !== 'number') return null
    if (parsed.expiresAt <= Date.now()) return null
    return {
      candidates: parsed.candidates.map(secureLogoUrl).filter((url): url is string => !!url),
      imdbId: parsed.imdbId,
      kind: parsed.kind,
      expiresAt: parsed.expiresAt,
    }
  } catch {
    return null
  }
}

export function rememberLogoCandidates(key: string, value: CachedLogoCandidates) {
  if (typeof window === 'undefined') return
  scheduleCacheWrite(`lookup:${key}`, JSON.stringify(value))
}

function rememberResolved(key: string, url: string) {
  if (/^(data|blob):/i.test(url) || typeof window === 'undefined') return
  scheduleCacheWrite(key, url)
}

type LogoSourceState = { signature: string; url: string | null }
type LoadedLogoState = { signature: string; url: string }
type FailedLogoState = { key: string; urls: Set<string> }
const sessionFailedUrls = new Set<string>()
const failureListeners = new Set<(url: string) => void>()

function rememberSessionFailure(url: string) {
  if (sessionFailedUrls.has(url)) return
  sessionFailedUrls.add(url)
  failureListeners.forEach((listener) => listener(url))
}

export function useLogoSources(
  key: string,
  sourceUrls: Array<string | null | undefined>,
  timeoutMs = IMAGE_TIMEOUT_MS,
): { url: string | null; onLoad: () => void; onError: () => void } {
  const sources = [...new Set(sourceUrls.map(secureLogoUrl).filter((url): url is string => !!url))]
  const signature = sources.join('\u0000')
  const [state, setState] = useState<LogoSourceState>({ signature: '', url: null })
  const [loaded, setLoaded] = useState<LoadedLogoState | null>(null)
  const failedRef = useRef<FailedLogoState>({ key, urls: new Set() })
  const sourcesRef = useRef(sources)
  sourcesRef.current = sources
  const isFailed = (source: string) =>
    sessionFailedUrls.has(source) || (failedRef.current.key === key && failedRef.current.urls.has(source))
  const nextSource = () => sources.find((source) => !isFailed(source)) ?? null
  const currentUrl = state.signature === signature ? state.url : null
  const url = currentUrl && !isFailed(currentUrl) ? currentUrl : nextSource()
  const activeRef = useRef({ signature, url })
  activeRef.current = { signature, url }

  useEffect(() => {
    if (failedRef.current.key !== key) failedRef.current = { key, urls: new Set() }
    const cached = readResolved(key, sources)
    const failed = failedRef.current.urls
    const next =
      cached && !failed.has(cached) && !sessionFailedUrls.has(cached)
        ? cached
        : sources.find((source) => !failed.has(source) && !sessionFailedUrls.has(source)) ?? null
    setState({ signature, url: next })
  }, [key, signature])

  useEffect(() => {
    const onFailure = (failedUrl: string) => {
      const currentSources = sourcesRef.current
      if (!currentSources.includes(failedUrl)) return
      if (failedRef.current.key !== key) failedRef.current = { key, urls: new Set() }
      failedRef.current.urls.add(failedUrl)
      setState({
        signature,
        url:
          currentSources.find(
            (source) =>
              !sessionFailedUrls.has(source) &&
              !(failedRef.current.key === key && failedRef.current.urls.has(source)),
          ) ?? null,
      })
    }
    failureListeners.add(onFailure)
    return () => {
      failureListeners.delete(onFailure)
    }
  }, [key, signature])

  useEffect(() => {
    if (!url || (loaded?.signature === signature && loaded.url === url)) return
    const timeout = window.setTimeout(() => {
      if (activeRef.current.signature !== signature || activeRef.current.url !== url) return
      rememberSessionFailure(url)
    }, timeoutMs)
    return () => window.clearTimeout(timeout)
  }, [loaded, signature, timeoutMs, url])

  useEffect(() => {
    if (loaded?.signature === signature && sources.includes(loaded.url)) {
      rememberResolved(key, loaded.url)
    }
  }, [key, loaded, signature])

  return {
    url,
    onLoad: () => {
      if (url && activeRef.current.signature === signature && activeRef.current.url === url) {
        setLoaded({ signature, url })
      }
    },
    onError: () => {
      if (!url || activeRef.current.signature !== signature || activeRef.current.url !== url) return
      if (failedRef.current.key !== key) failedRef.current = { key, urls: new Set() }
      failedRef.current.urls.add(url)
      const next = sources.find((source) => !failedRef.current.urls.has(source) && !sessionFailedUrls.has(source)) ?? null
      setState({ signature, url: next })
      rememberSessionFailure(url)
    },
  }
}
