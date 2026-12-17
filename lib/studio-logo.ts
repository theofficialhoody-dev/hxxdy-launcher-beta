'use client'

import { useEffect, useState } from 'react'
import {
  cleanTitleQuery,
  findCinemetaMatch,
  normalizeMediaTitle,
  scoreMediaTitle,
} from '@/lib/cinemeta'
import { anilistTitle } from '@/lib/anilist'
import { tmdbLogoUrl } from '@/lib/logo-resolver'

/**
 * Studio attribution. The launcher knows which APP plays a title (Nuvio); the studio that made it is not
 * in anything the hero or the shelves already fetch - Cinemeta has no production company and the TMDB
 * addon's meta drops `production_companies` - so the mark comes from Wikidata, which the page can query
 * with no key:
 *
 *   P345 (IMDb id) / P4947 (TMDB movie id) / P4983 (TMDB series id)
 *     -> P272 production company, else P750 distributor, else P449 original network
 *     -> that entity's P154 logo on Wikimedia Commons.
 *
 * IMDb first because Cinemeta already hands one out for every trending pick and Taste pick, and it maps
 * more reliably than the TMDB ids (Wikidata's TMDB properties lag on new shows). Production company wins
 * as the studio that made the title; the distributor is where most recent films put their brand
 * (Verity -> Amazon MGM Studios, Tony -> A24) and the network is the last resort (The Mentalist -> CBS).
 *
 * Everything is batched: a row that mounts seven cards, or the hero swapping slides, collapses into one
 * SPARQL request per id kind and waits for D-pad input to settle before starting. If Wikidata/TMDB have no
 * match, series try TVMaze's network first, then Cinemeta meta fields; provider branding is the final
 * fallback. Positive marks live for 30 days, while misses are retried after three minutes.
 */
export type StudioMark = { name: string; logo?: string; logoFallbacks?: string[] }

type Kind = 'movie' | 'series'
/** `any` is a TMDB id with no type: both properties are asked. */
type LookupKind = Kind | 'any'
type Binding = Record<string, { value: string } | undefined>

/// v18 caps the fallback chain at four URLs and purges the long-chain cache.
const CACHE_KEY = 'launcher.studio.v18'

const STALE_KEYS = [
  'launcher.studio.v1',
  'launcher.studio.v2',
  'launcher.studio.v3',
  'launcher.studio.v4',
  'launcher.studio.v5',
  'launcher.studio.v6',
  'launcher.studio.v7',
  'launcher.studio.v8',
  'launcher.studio.v9',
  'launcher.studio.v10',
  'launcher.studio.v11',
  'launcher.studio.v12',
  'launcher.studio.v13',
  'launcher.studio.v14',
  'launcher.studio.v15',
  'launcher.studio.v16',
  'launcher.studio.v17',
]
const CACHE_LIMIT = 500
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000
const MISS_TTL_MS = 3 * 60 * 1000
/** Primary plus three fallbacks: enough to cross local/Commons, TMDB and a secondary Commons file. */
const MAX_LOGO_FALLBACKS = 3
const SPARQL = 'https://query.wikidata.org/sparql'
const COMMONS_API = 'https://commons.wikimedia.org/w/api.php'
const TMDB_API = 'https://api.themoviedb.org/3'
const TMDB_API_KEY = process.env.NEXT_PUBLIC_TMDB_API_KEY ?? ''
const TVMAZE_API = 'https://api.tvmaze.com'
const CINEMETA_META = 'https://v3-cinemeta.strem.io/meta'
/** `Special:FilePath` is a 301 to the real file, and that redirect carries no CORS header - the canvas
 *  probe would taint and every mark would stay as authored (black). The API hands out the direct
 *  `thumb.wikimedia.org` URL instead, which is a plain 200 with `Access-Control-Allow-Origin: *`. */
const COMMONS_FILE_PATH = /^https:\/\/commons\.wikimedia\.org\/wiki\/Special:FilePath\/([^?#]+)$/
const FLUSH_MS = 60
const NAVIGATION_SETTLE_MS = 220
const CACHE_WRITE_DEBOUNCE_MS = 100
const TIMEOUT_MS = 4000
/** A keyed TMDB probe chains a find, two details and up to ten image calls; never hold the batch longer. */
const TMDB_MERGE_BUDGET_MS = 2500
const TMDB_KEY = /^(movie|series|any):(\d+)$/
const IMDB_KEY = /^imdb:(tt\d+)$/i

type CachedMark = { mark: StudioMark | null; expiresAt: number }
type Marks = Record<string, CachedMark>

let marks: Marks | null = null
let cacheWriteTimer: number | null = null
let cacheIdleHandle: number | null = null

function stored(): Marks {
  if (marks) return marks
  if (typeof window === 'undefined') {
    marks = {}
    return marks
  }
  for (const key of STALE_KEYS) {
    try {
      window.localStorage.removeItem(key)
    } catch {
      // No storage access: nothing to clean.
    }
  }
  try {
    const parsed = JSON.parse(window.localStorage.getItem(CACHE_KEY) ?? '{}') as { marks?: Marks }
    if (parsed?.marks) {
      const valid = Object.entries(parsed.marks).filter(([, entry]) => {
        const validMark = entry?.mark === null || (typeof entry?.mark?.name === 'string' && !!entry.mark.name)
        if (!validMark || typeof entry?.expiresAt !== 'number' || entry.expiresAt <= Date.now()) return false
        // A curated brand must not keep an arbitrary remote mark. An aliased name (Paramount Domestic
        // Television, ABC) used to cache a Commons disc that flattens into a featureless white circle, so
        // drop it and let the next lookup resolve the curated mark.
        return true
      })
      const sanitized: Marks = {}
      for (const [key, entry] of valid.slice(-CACHE_LIMIT)) sanitized[key] = entry
      marks = sanitized
      return marks
    }
  } catch {
    // No storage or an older blob: start clean and rewrite it on the first result.
  }
  marks = {}
  return marks
}

function scheduleCacheWrite() {
  if (typeof window === 'undefined') return
  if (cacheWriteTimer !== null) window.clearTimeout(cacheWriteTimer)
  if (cacheIdleHandle !== null && typeof window.cancelIdleCallback === 'function') {
    window.cancelIdleCallback(cacheIdleHandle)
    cacheIdleHandle = null
  }
  cacheWriteTimer = window.setTimeout(() => {
    cacheWriteTimer = null
    const flush = () => {
      cacheIdleHandle = null
      try {
        window.localStorage.setItem(CACHE_KEY, JSON.stringify({ marks: stored() }))
      } catch {
        // The in-memory cache still covers this session.
      }
    }
    if (typeof window.requestIdleCallback === 'function') {
      cacheIdleHandle = window.requestIdleCallback(flush, { timeout: 750 })
    } else {
      flush()
    }
  }, CACHE_WRITE_DEBOUNCE_MS)
}

function remember(key: string, mark: StudioMark | null) {
  const store = stored()
  delete store[key]
  store[key] = {
    mark,
    // A name without a logo is still a miss: retry it soon instead of pinning a text pill for 30 days.
    expiresAt: Date.now() + (mark?.logo ? CACHE_TTL_MS : MISS_TTL_MS),
  }
  const keys = Object.keys(store)
  // Insertion-ordered: drop the oldest titles so a long session stays bounded.
  if (keys.length > CACHE_LIMIT) for (const key of keys.slice(0, keys.length - CACHE_LIMIT)) delete store[key]
  scheduleCacheWrite()
}

function normalizeTitle(value: string): string {
  return normalizeMediaTitle(value)
}

/**
 * Hand-added marks for what Wikidata cannot attribute. Some releases carry neither P272 (production
 * company) nor P750 (distributor) - A Talent for Murder (Q131935663, 2026) has only its IMDb and TMDB
 * ids - so the generic lookup returned nothing and the badge fell back to the app mark. Keyed by IMDb
 * id, TMDB id AND normalized title, because a caller may know only one of them (a hero slide has the
 * IMDb id, a Taste pick the title, a Nuvio resume intent the TMDB id).
 * The file is vendored under `public/studios/` rather than hot-linked: same-origin, no CORS-probe
 * taint and no CDN build artifact in the render path.
 */
const BLEECKER_STREET: StudioMark = { name: 'Bleecker Street', logo: '/studios/bleecker-street.svg' }
const MANUAL_MARKS: Record<string, StudioMark> = {
  tt14129116: BLEECKER_STREET,
  '1084409': BLEECKER_STREET,
  'a talent for murder': BLEECKER_STREET,
}
/** Studios whose Wikidata item has no P154 logo file of its own, keyed by normalized label. */
const MANUAL_STUDIOS: Record<string, string> = { 'bleecker street': BLEECKER_STREET.logo! }

/** Networks and streamers, keyed by normalized Wikidata/TMDB label -> canonical key in NETWORK_MARKS. */
const NETWORK_ALIASES: Record<string, string> = {
  netflix: 'netflix',
  'netflix streaming services': 'netflix',
  'netflix originals': 'netflix',
  'apple tv': 'apple tv',
  'apple tv plus': 'apple tv',
  'amazon prime video': 'prime video',
  'amazon video': 'prime video',
  'prime video': 'prime video',
  'hbo max': 'max',
  'max originals': 'max',
  'disney plus': 'disney',
  disney: 'disney',
  'disney channel': 'disney',
  'paramount plus': 'paramount',
  'paramount network': 'paramount network',
  'mgm plus': 'mgm+',
  'mgm plus network': 'mgm+',
  mgm: 'mgm+',
  epix: 'mgm+',
  showtime: 'showtime',
  'amc plus': 'amc+',
  amc: 'amc',
  fx: 'fx',
  fox: 'fox',
  hbo: 'hbo',
  cbs: 'cbs',
  nbc: 'nbc',
  abc: 'abc',
  starz: 'starz',
  'usa network': 'usa',
  // Full broadcaster names, so a disc-shaped mark (ABC/CBS/NBC) resolves to its clean pill instead of
  // being inverted into a plain white circle.
  'abc television network': 'abc',
  'american broadcasting company': 'abc',
  'cbs television network': 'cbs',
  'columbia broadcasting system': 'cbs',
  'nbc television network': 'nbc',
  'national broadcasting company': 'nbc',
  'fox broadcasting company': 'fox',
  'british broadcasting corporation': 'bbc',
  'showtime networks': 'showtime',
  'amc networks': 'amc',
  'fx networks': 'fx',
  bbc: 'bbc',
  'bbc one': 'bbc',
  hulu: 'hulu',
  peacock: 'peacock',
  crunchyroll: 'crunchyroll',
  tubi: 'tubi',
  'pluto tv': 'pluto tv',
  nickelodeon: 'nickelodeon',
  'nickelodeon network': 'nickelodeon',
  'cartoon network': 'cartoon network',
  'showtime network': 'showtime',
  'starz entertainment': 'starz',
  'fox networks': 'fox',
  'fox broadcasting': 'fox',
}

/** Production companies, keyed by normalized label -> display name (resolved through STUDIO_MARKS). */
const STUDIO_ALIASES: Record<string, string> = {
  'warner bros pictures': 'Warner Bros. Pictures',
  'warner bros': 'Warner Bros. Pictures',
  'warner brothers': 'Warner Bros. Pictures',
  'warner bros animation': 'Warner Bros. Animation',
  'warner bros television': 'Warner Bros. Television',
  'warner bros discovery': 'Warner Bros. Discovery',
  'warner bros entertainment': 'Warner Bros. Entertainment',
  'universal pictures': 'Universal Pictures',
  'universal studios': 'Universal Pictures',
  'universal city studios': 'Universal Pictures',
  illumination: 'Illumination',
  'illumination entertainment': 'Illumination',
  '20th century studios': '20th Century Studios',
  '20th century fox': '20th Century Studios',
  'twentieth century fox': '20th Century Studios',
  'searchlight pictures': 'Searchlight Pictures',
  'fox searchlight pictures': 'Searchlight Pictures',
  'columbia pictures': 'Columbia Pictures',
  'sony pictures': 'Sony Pictures',
  'sony pictures entertainment': 'Sony Pictures',
  'sony pictures animation': 'Sony Pictures Animation',
  'paramount pictures': 'Paramount Pictures',
  'paramount television': 'Paramount Television',
  'paramount domestic television': 'Paramount Television',
  'cbs studios': 'CBS Studios',
  'cbs television studios': 'CBS Studios',
  'universal television': 'Universal Television',
  '20th television': '20th Television',
  '20th century fox television': '20th Television',
  'sony pictures television': 'Sony Pictures Television',
  'lionsgate television': 'Lionsgate Television',
  'abc studios': 'ABC Studios',
  'abc signature': 'ABC Signature',
  'walt disney pictures': 'Walt Disney Pictures',
  'marvel studios': 'Marvel Studios',
  'marvel entertainment': 'Marvel Studios',
  'dc studios': 'DC Studios',
  'dc films': 'DC Studios',
  a24: 'A24',
  lionsgate: 'Lionsgate',
  'lionsgate films': 'Lionsgate',
  blumhouse: 'Blumhouse',
  'blumhouse productions': 'Blumhouse',
  dreamworks: 'DreamWorks',
  'dreamworks pictures': 'DreamWorks Pictures',
  'dreamworks animation': 'DreamWorks Animation',
  pixar: 'Pixar',
  'pixar animation studios': 'Pixar',
  'metro goldwyn mayer': 'Metro-Goldwyn-Mayer',
  'new line cinema': 'New Line Cinema',
  'amazon mgm studios': 'Amazon MGM Studios',
  'amazon mgm': 'Amazon MGM Studios',
  'tango entertainment': 'Tango',
  tango: 'Tango',
  'disney television animation': 'Disney Television Animation',
  'disney tv animation': 'Disney Television Animation',
  'walt disney television animation': 'Disney Television Animation',
  'disney branded television': 'Disney Television Animation',
  'dreamworks animation television': 'DreamWorks Animation',
}

/**
 * Curated names for the major studios. A local `public/brands/` asset always wins; with no local file the
 * resolver attaches the real Wikidata/Commons/TMDB logo, and the text pill is only the last resort.
 */
const STUDIO_MARKS: Record<string, StudioMark> = {
  'warner bros pictures': { name: 'Warner Bros. Pictures' },
  'warner bros animation': { name: 'Warner Bros. Animation' },
  'warner bros television': { name: 'Warner Bros. Television' },
  'warner bros discovery': { name: 'Warner Bros. Discovery' },
  'warner bros entertainment': { name: 'Warner Bros. Entertainment' },
  'universal pictures': { name: 'Universal Pictures' },
  illumination: { name: 'Illumination' },
  '20th century studios': { name: '20th Century Studios' },
  'searchlight pictures': { name: 'Searchlight Pictures' },
  'columbia pictures': { name: 'Columbia Pictures' },
  'sony pictures': { name: 'Sony Pictures' },
  'sony pictures animation': { name: 'Sony Pictures Animation' },
  'paramount pictures': { name: 'Paramount Pictures' },
  'paramount television': { name: 'Paramount Television' },
  'cbs studios': { name: 'CBS Studios' },
  'universal television': { name: 'Universal Television' },
  '20th television': { name: '20th Television' },
  'sony pictures television': { name: 'Sony Pictures Television' },
  'lionsgate television': { name: 'Lionsgate Television' },
  'abc studios': { name: 'ABC Studios' },
  'abc signature': { name: 'ABC Signature' },
  'walt disney pictures': { name: 'Walt Disney Pictures' },
  'marvel studios': { name: 'Marvel Studios' },
  'dc studios': { name: 'DC Studios' },
  a24: { name: 'A24' },
  lionsgate: { name: 'Lionsgate' },
  blumhouse: { name: 'Blumhouse' },
  dreamworks: { name: 'DreamWorks' },
  'dreamworks pictures': { name: 'DreamWorks Pictures' },
  'dreamworks animation': { name: 'DreamWorks Animation' },
  pixar: { name: 'Pixar' },
  'metro goldwyn mayer': { name: 'Metro-Goldwyn-Mayer' },
  'new line cinema': { name: 'New Line Cinema' },
  'amazon mgm studios': { name: 'Amazon MGM Studios' },
  tango: { name: 'Tango' },
  'disney television animation': { name: 'Disney Television Animation' },
}

const NETWORK_MARKS: Record<string, StudioMark> = {
  netflix: { name: 'Netflix', logo: '/brands/netflix.svg' },
  hulu: { name: 'Hulu', logo: '/brands/hulu.svg' },
  'apple tv': { name: 'Apple TV+', logo: '/brands/apple-tv.svg' },
  'prime video': { name: 'Prime Video', logo: '/brands/prime-video.svg' },
  disney: { name: 'Disney+', logo: '/brands/disney-plus.svg' },
  max: { name: 'Max', logo: '/brands/max.svg' },
  paramount: { name: 'Paramount+', logo: '/brands/paramount-plus.svg' },
  'paramount network': { name: 'Paramount Network' },
  'mgm+': { name: 'MGM+' },
  peacock: { name: 'Peacock', logo: '/brands/peacock.svg' },
  crunchyroll: { name: 'Crunchyroll', logo: '/brands/crunchyroll.svg' },
  tubi: { name: 'Tubi', logo: '/brands/tubi.svg' },
  'pluto tv': { name: 'Pluto TV', logo: '/brands/pluto-tv.svg' },
  'amc+': { name: 'AMC+' },
  amc: { name: 'AMC' },
  fx: { name: 'FX' },
  fox: { name: 'FOX' },
  hbo: { name: 'HBO' },
  cbs: { name: 'CBS' },
  nbc: { name: 'NBC' },
  abc: { name: 'ABC' },
  showtime: { name: 'Showtime' },
  starz: { name: 'Starz' },
  usa: { name: 'USA Network' },
  bbc: { name: 'BBC' },
  'cartoon network': { name: 'Cartoon Network' },
  nickelodeon: { name: 'Nickelodeon' },
}

/**
 * The curated mark for a known network/streamer or major studio, or `null` for anything else. Shared by
 * every resolution path, so a co-production's LLC cannot outrank the brand that is actually listed.
 */
function canonicalMajor(value?: string | null): StudioMark | null {
  const normalized = normalizeTitle(value ?? '')
  if (!normalized) return null
  const network = NETWORK_MARKS[NETWORK_ALIASES[normalized] ?? normalized]
  if (network) return network
  const display = STUDIO_ALIASES[normalized]
  if (display) {
    const studio = STUDIO_MARKS[normalizeTitle(display)]
    if (studio) return studio
    const logo = MANUAL_STUDIOS[normalizeTitle(display)]
    return { name: display, ...(logo ? { logo } : {}) }
  }
  return STUDIO_MARKS[normalized] ?? null
}

function markForName(value?: string | null): StudioMark | null {
  const name = value?.trim()
  if (!name) return null
  const major = canonicalMajor(name)
  if (major) return major
  const normalized = normalizeTitle(name)
  const logo = MANUAL_STUDIOS[normalized]
  return { name, ...(logo ? { logo } : {}) }
}

const FORCE_WHITE_STUDIOS = new Set([
  'mappa',
  'amazon mgm studios',
  'amazon mgm',
  'focus features',
  'starz',
  'starz entertainment',
  'netflix',
  'hulu',
  'apple tv',
  'prime video',
  'max',
  'paramount',
  'peacock',
  'crunchyroll',
  'tubi',
  'pluto tv',
  'disney',
  'disney studios',
  'walt disney pictures',
  'walt disney animation studios',
  'walt disney studios',
])

/** True when a studio mark must be drawn white regardless of the colours in its file. */
export function studioMarkIsWhite(name?: string | null): boolean {
  const normalized = normalizeTitle(name ?? '')
  if (!normalized) return false
  // Covers "Disney Television Animation", "Disney Branded Television", "Walt Disney ..." and friends.
  return FORCE_WHITE_STUDIOS.has(normalized) || normalized.startsWith('disney ') || normalized.startsWith('walt disney')
}

/** A mark we ship ourselves, which wins over both the cache and the network (so editing the table above
 *  takes effect immediately instead of after the 30-day cache expires). */
function manualMark(idKey?: string | null, title?: string): StudioMark | null {
  const ids = parseIdKey(idKey)
  const id = ids?.imdb ?? ids?.tmdb?.id
  if (id && MANUAL_MARKS[id]) return MANUAL_MARKS[id]
  const normalized = normalizeTitle(title ?? '')
  return normalized ? MANUAL_MARKS[normalized] ?? null : null
}

type Ids = { tmdb?: { kind: LookupKind; id: string }; imdb?: string }

function parseIdKey(key?: string | null): Ids | null {
  if (!key) return null
  const tmdb = TMDB_KEY.exec(key)
  if (tmdb) return { tmdb: { kind: tmdb[1] as LookupKind, id: tmdb[2] } }
  const imdb = IMDB_KEY.exec(key)
  return imdb ? { imdb: imdb[1] } : null
}

/** Cache key: an id the caller already has, otherwise the title (a Cinemeta search has to resolve it). */
function cacheKey(idKey?: string | null, title?: string, kind?: Kind, year?: string): string | null {
  if (parseIdKey(idKey)) return idKey as string
  const cleaned = cleanTitleQuery(title ?? '', year)
  const normalized = normalizeTitle(cleaned.title)
  return normalized ? `title:${kind ?? 'any'}:${normalized}:${cleaned.year ?? ''}` : null
}

function secure(url: string): string {
  return url.replace(/^http:/, 'https:')
}

async function tmdbJson<T>(url: string): Promise<T | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!response.ok) return null
    return (await response.json()) as T
  } catch {
    return null
  }
}

type TmdbLogoSource = { id?: number; name?: string; logo_path?: string | null }
type TmdbTitleDetails = { production_companies?: TmdbLogoSource[]; networks?: TmdbLogoSource[] }
type TmdbTitleId = { kind: Kind; id: string }
type TmdbSearchCandidate = {
  id?: number
  title?: string
  name?: string
  release_date?: string
  first_air_date?: string
}

async function tmdbSearchTitleIds(want: Want): Promise<TmdbTitleId[]> {
  if (!want.title) return []
  const cleaned = cleanTitleQuery(want.title, want.year)
  const kinds: Kind[] = want.kind ? [want.kind, otherKind(want.kind)] : ['series', 'movie']
  const matches = await Promise.all(
    kinds.map(async (kind) => {
      const endpoint = kind === 'movie' ? 'movie' : 'tv'
      const response = await tmdbJson<{ results?: TmdbSearchCandidate[] }>(
        `${TMDB_API}/search/${endpoint}?query=${encodeURIComponent(cleaned.title)}&api_key=${TMDB_API_KEY}`,
      )
      const best = (response?.results ?? [])
        .map((candidate) => ({
          candidate,
          score: scoreMediaTitle(
            cleaned.title,
            candidate.title ?? candidate.name ?? '',
            cleaned.year,
            (kind === 'movie' ? candidate.release_date : candidate.first_air_date)?.slice(0, 4),
          ),
        }))
        .filter((entry) => entry.candidate.id && entry.score >= 0.65)
        .sort((a, b) => b.score - a.score)[0]
      return best?.candidate.id ? { kind, id: String(best.candidate.id) } : null
    }),
  )
  return matches.filter((match): match is TmdbTitleId => match !== null)
}

async function tmdbTitleIds(want: Want): Promise<TmdbTitleId[]> {
  if (want.tmdb) {
    if (want.tmdb.kind !== 'any') return [{ kind: want.tmdb.kind, id: want.tmdb.id }]
    return [
      { kind: 'series', id: want.tmdb.id },
      { kind: 'movie', id: want.tmdb.id },
    ]
  }
  if (!TMDB_API_KEY) return []
  if (want.imdb) {
    const found = await tmdbJson<{ movie_results?: { id?: number }[]; tv_results?: { id?: number }[] }>(
      `${TMDB_API}/find/${encodeURIComponent(want.imdb)}?external_source=imdb_id&api_key=${TMDB_API_KEY}`,
    )
    const tvId = found?.tv_results?.[0]?.id
    const movieId = found?.movie_results?.[0]?.id
    const foundIds = [
      ...(tvId ? [{ kind: 'series' as const, id: String(tvId) }] : []),
      ...(movieId ? [{ kind: 'movie' as const, id: String(movieId) }] : []),
    ]
    if (foundIds.length) return foundIds
  }
  return tmdbSearchTitleIds(want)
}

async function tmdbStudioMark(want: Want): Promise<StudioMark | null> {
  if (!TMDB_API_KEY) return null
  for (const titleId of await tmdbTitleIds(want)) {
    const endpoint = titleId.kind === 'movie' ? 'movie' : 'tv'
    const details = await tmdbJson<TmdbTitleDetails>(
      `${TMDB_API}/${endpoint}/${titleId.id}?api_key=${TMDB_API_KEY}`,
    )
    if (!details) continue

    const companies = (details.production_companies ?? []).map((source) => ({
      source,
      type: 'company' as const,
    }))
    const networks = (details.networks ?? []).map((source) => ({ source, type: 'network' as const }))
    // A series is branded by its network, a film by its studio. Co-productions list several companies, so
    // a known major anywhere in either list outranks whichever LLC TMDB happened to list first.
    const ordered =
      titleId.kind === 'series' ? [...networks, ...companies] : [...companies, ...networks]
    const majorEntry = ordered.find(({ source }) => canonicalMajor(source.name)) ?? null
    const majorMark = majorEntry ? canonicalMajor(majorEntry.source.name) : null
    const ranked = majorEntry
      ? [majorEntry, ...ordered.filter((entry) => entry !== majorEntry)]
      : ordered
    const paths = ranked
      .map(({ source }) => source.logo_path)
      .filter((path): path is string => !!path)
    // Probe `/images` for names a brand can actually use: every missing-logo major, then a small window
    // when no known brand is listed at all.
    const missingLogoCandidates = ranked
      .filter(({ source }) => source.id && !source.logo_path)
      .slice(0, majorMark ? 10 : 4)
    const imagePaths = await Promise.all(
      missingLogoCandidates.map(async ({ source, type }) => {
        const body = await tmdbJson<{ logos?: { file_path?: string | null; vote_average?: number }[] }>(
          `${TMDB_API}/${type}/${source.id}/images?api_key=${TMDB_API_KEY}`,
        )
        return (body?.logos ?? [])
          .filter((image): image is { file_path: string; vote_average?: number } => !!image.file_path)
          .sort((a, b) => (b.vote_average ?? 0) - (a.vote_average ?? 0))
          .map((image) => image.file_path)
      }),
    )
    const logoFallbacks = [...new Set([...paths, ...imagePaths.flat()].map((path) => tmdbLogoUrl(path, 'w500')))]
      .filter((url): url is string => !!url)
    const preferredName =
      majorMark?.name ??
      ranked.find(({ source }) => source.logo_path)?.source.name ??
      ranked.find(({ source }) => source.name)?.source.name
    if (!preferredName) continue
    // Local brand art first, then the real remote logo; a pill only happens when no URL resolves.
    const primary = majorMark?.logo ?? logoFallbacks[0]
    return {
      name: preferredName,
      ...(primary ? { logo: primary } : {}),
      logoFallbacks: logoFallbacks.filter((url) => url !== primary).slice(0, MAX_LOGO_FALLBACKS),
    }
  }
  return null
}

/** Direct, CORS-clean rendition of a Commons `Special:FilePath` URL (a 512 px PNG of it). */
async function directThumb(logo: string): Promise<string | null> {
  const match = COMMONS_FILE_PATH.exec(logo)
  if (!match) return null
  const name = decodeURIComponent(match[1]).replace(/_/g, ' ')
  try {
    const res = await fetch(
      `${COMMONS_API}?action=query&format=json&origin=*&prop=imageinfo&iiprop=url&iiurlwidth=512&titles=${encodeURIComponent(`File:${name}`)}`,
      { signal: AbortSignal.timeout(TIMEOUT_MS) },
    )
    if (!res.ok) return null
    const body = (await res.json()) as {
      query?: { pages?: Record<string, { imageinfo?: { thumburl?: string; url?: string }[] }> }
    }
    const info = Object.values(body.query?.pages ?? {})[0]?.imageinfo?.[0]
    const url = info?.thumburl ?? info?.url
    return url ? secure(url).split('?')[0] : null
  } catch {
    return null
  }
}

type Want = Ids & {
  key: string
  title?: string
  kind?: Kind
  year?: string
  settle: (mark: StudioMark | null) => void
}

const pending = new Map<string, Want>()
const waiters = new Map<string, Array<(mark: StudioMark | null) => void>>()
let timer: number | null = null
let idleHandle: number | null = null
let fallbackIdleTimer: number | null = null
let settleUntil = 0

function cancelScheduledFlush() {
  if (timer !== null) window.clearTimeout(timer)
  timer = null
  if (idleHandle !== null && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idleHandle)
  idleHandle = null
  if (fallbackIdleTimer !== null) window.clearTimeout(fallbackIdleTimer)
  fallbackIdleTimer = null
}

function scheduleFlush() {
  if (!pending.size) return
  cancelScheduledFlush()
  timer = window.setTimeout(() => {
    timer = null
    const run = () => {
      idleHandle = null
      fallbackIdleTimer = null
      if (Date.now() < settleUntil) {
        scheduleFlush()
        return
      }
      void flush()
    }
    if (typeof window.requestIdleCallback === 'function') {
      idleHandle = window.requestIdleCallback(run, { timeout: 500 })
    } else {
      fallbackIdleTimer = window.setTimeout(run, 0)
    }
  }, Math.max(FLUSH_MS, settleUntil - Date.now()))
}

export function deferStudioLookups() {
  settleUntil = Date.now() + NAVIGATION_SETTLE_MS
  scheduleFlush()
}

function enqueue(want: Want) {
  const activeWaiters = waiters.get(want.key)
  if (activeWaiters) {
    activeWaiters.push(want.settle)
    return
  }
  waiters.set(want.key, [want.settle])
  pending.set(want.key, want)
  scheduleFlush()
}

function idsQuery(property: string, ids: string[]): string {
  return `SELECT ?id ?coLabel ?logo ?distLabel ?distLogo ?netLabel ?netLogo WHERE {
  VALUES ?id { ${ids.map((id) => `"${id}"`).join(' ')} }
  ?title wdt:${property} ?id .
  OPTIONAL { ?title wdt:P272 ?co . OPTIONAL { ?co wdt:P154 ?logo } }
  OPTIONAL { ?title wdt:P750 ?dist . OPTIONAL { ?dist wdt:P154 ?distLogo } }
  OPTIONAL { ?title wdt:P449 ?net . OPTIONAL { ?net wdt:P154 ?netLogo } }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}`
}

/** One retry: a cold query on a slow box can time out, and a lost mark would otherwise show for the session. */
async function sparql(query: string): Promise<Binding[]> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`${SPARQL}?format=json&query=${encodeURIComponent(query)}`, {
        headers: { Accept: 'application/sparql-results+json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (!res.ok) throw new Error(`wikidata ${res.status}`)
      const body = (await res.json()) as { results?: { bindings?: Binding[] } }
      return body.results?.bindings ?? []
    } catch (error) {
      if (attempt >= 1) throw error
      await new Promise((resolve) => setTimeout(resolve, 400))
    }
  }
}

function otherKind(kind: Kind): Kind {
  return kind === 'movie' ? 'series' : 'movie'
}

/**
 * Exact-title search against the catalogue the launcher already browses: title -> IMDb id. `order` is the
 * list of types to try, because one name can be both - Attack on Titan is a live-action film AND the anime
 * series, and guessing only the first hit meant the series never got looked up at all.
 */
/**
 * Query variants for a title with punctuation or a subtitle. The full title is tried first; only a miss
 * falls back to the parent before a colon and to a punctuation-loose form, so a special like
 * "Sing: Thriller" can still resolve the studio behind "Sing".
 */
function searchQueries(title: string, year?: string): string[] {
  const base = cleanTitleQuery(title, year).title
  const parent = base.replace(/\s*[:–—]\s+.*$/, '').trim()
  const loose = base.replace(/[^\w\s]+/g, ' ').replace(/\s+/g, ' ').trim()
  return [...new Set([base, parent, loose].filter(Boolean))]
}

async function searchCinemetaTitle(
  title: string,
  order: Kind[],
  year?: string,
): Promise<{ id: string | null; kind: Kind } | null> {
  const cleaned = cleanTitleQuery(title, year)
  for (const query of searchQueries(cleaned.title, cleaned.year)) {
    const match = await findCinemetaMatch(query, order, cleaned.year, false, true)
    if (match) return { id: match.id, kind: match.type }
  }
  return null
}

async function searchImdbId(title: string, order: Kind[], year?: string): Promise<string | null> {
  return (await searchCinemetaTitle(title, order, year))?.id ?? null
}

type TvMazeShow = {
  name?: string
  premiered?: string | null
  network?: { name?: string | null } | null
  webChannel?: { name?: string | null } | null
}

type TvMazeSearchResult = { show?: TvMazeShow }
type CinemetaFullMeta = { meta?: Record<string, unknown> }

const keylessMarkCache = new Map<string, CachedMark>()
const keylessMarkInFlight = new Map<string, Promise<StudioMark | null>>()

async function publicJson<T>(url: string): Promise<T | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!response.ok) return null
    return (await response.json()) as T
  } catch {
    return null
  }
}

/** File titles that describe a photo of a place or person, not a transparent wordmark. */
const COMMONS_NOT_A_LOGO =
  /\b(photo|photograph|screenshot|building|headquarters|offices?|person|people|sign|store|billboard|statue)\b/i

/**
 * Verified Commons files for curated names whose search hit is ambiguous: "ABC logo" is ABC Australia and
 * "HBO logo" lands on HBO Max. One direct lookup is also cheaper than a search.
 */
const COMMONS_FILES: Record<string, string> = {
  ABC: 'ABC 2021 Red.svg',
  'MGM+': 'MGM+ logo.svg',
  HBO: 'HBO logo.svg',
  FX: 'FX 2008 logo.svg',
  AMC: 'AMC logo 2016.svg',
  CBS: 'CBS logo (2015).svg',
  NBC: 'NBC logo 2022.svg',
  Illumination: 'Illumination Entertainment logo.svg',
  'Warner Bros.': 'Warner Bros. logo 2023.svg',
  'Warner Bros. Pictures': 'Warner Bros. logo 2023.svg',
  'Universal Pictures': 'Universal Pictures logo.svg',
  'Paramount Pictures': 'Paramount Pictures Corporation logo.svg',
  'Sony Pictures': 'Sony Pictures logo.svg',
  A24: 'A24 logo.svg',
  Pixar: 'Pixar logo.svg',
  'Marvel Studios': 'Marvel Studios logo.svg',
  'Searchlight Pictures': 'Searchlight Pictures logo.svg',
  'DC Studios': 'DC Studios logo.svg',
  'Metro-Goldwyn-Mayer': 'Metro-Goldwyn-Mayer logo.svg',
  'Sony Pictures Television': 'Sony Pictures Television logo.svg',
  'Warner Bros. Animation': 'Warner Bros. Animation logo.svg',
  '20th Century Studios': '20th Century Studios (2021).svg',
  Lionsgate: 'Lionsgate Logo.svg',
  Blumhouse: 'Blumhouse Productions logo.svg',
  'Columbia Pictures': 'Logo of Columbia Pictures Industries, Inc.png',
  'New Line Cinema': 'New Line Cinema 2011.svg',
  Showtime: 'Showtime.svg',
  Starz: 'Starz 2022.svg',
  BBC: 'BBC Logo 2021.svg',
  'Cartoon Network': 'Cartoon Network 2010 logo.svg',
  Nickelodeon: 'Nickelodeon 2023 logo.svg',
  'Disney Television Animation': 'Disney Television Animation logo.png',
  DreamWorks: 'DreamWorks Pictures.svg',
  'DreamWorks Pictures': 'DreamWorks Pictures.svg',
  'DreamWorks Animation': 'DreamWorks Pictures.svg',
  Ufotable: 'Ufotable logo.svg',
  Bones: 'Bones logo.svg',
  CloverWorks: 'CloverWorks Logo.svg',
}

/** Case-insensitive lookup: AniList writes "bones", Commons writes "Bones logo.svg". */
const COMMONS_FILE_KEYS = new Map(
  Object.entries(COMMONS_FILES).map(([name, file]) => [name.toLowerCase(), file]),
)

type CommonsPage = { title?: string; imageinfo?: { thumburl?: string; url?: string }[] }

function commonsImage(page: CommonsPage): string | null {
  const info = page.imageinfo?.[0]
  const url = info?.thumburl ?? info?.url
  return url ? secure(url).split('?')[0] : null
}

/** One Commons API call: the imageinfo already carries the 512 px rendition of a `.svg`. */
async function commonsPages(params: string): Promise<CommonsPage[]> {
  const body = await publicJson<{ query?: { pages?: Record<string, CommonsPage> } }>(
    `${COMMONS_API}?action=query&format=json&origin=*&prop=imageinfo&iiprop=url&iiurlwidth=512&${params}`,
  )
  return Object.values(body?.query?.pages ?? {})
}

/** Same name, same promise: a row of ABC cards must not each search Commons. */
const commonsMarks = new Map<string, Promise<StudioMark | null>>()

function commonsMark(name: string): Promise<StudioMark | null> {
  const key = name.trim().toLowerCase()
  if (!key) return Promise.resolve(null)
  const active = commonsMarks.get(key)
  if (active) return active
  const request = resolveCommonsMark(name)
  commonsMarks.set(key, request)
  while (commonsMarks.size > CACHE_LIMIT) {
    const oldest = commonsMarks.keys().next().value
    if (oldest) commonsMarks.delete(oldest)
  }
  return request
}

async function resolveCommonsMark(name: string): Promise<StudioMark | null> {
  const mark = markForName(name)
  if (!mark) return null
  // Local art always wins. Without it the real wordmark is still the goal: a curated name must render its
  // graphic logo, so Commons is asked for every name that has no local `/brands` file.
  if (mark.logo) return mark

  const known = COMMONS_FILE_KEYS.get(mark.name.toLowerCase())
  if (known) {
    const page = (await commonsPages(`titles=${encodeURIComponent(`File:${known}`)}`))[0]
    const logo = page ? commonsImage(page) : null
    if (logo) return { ...mark, logo }
  }

  const aliases = [mark.name, `${mark.name} logo`]
  for (const queryName of aliases) {
    const pages = await commonsPages(
      `generator=search&gsrnamespace=6&gsrlimit=10&gsrsearch=${encodeURIComponent(queryName)}`,
    )
    const best = pages
      .filter((page) => {
        const title = page.title ?? ''
        return /\.(svg|png)$/i.test(title) && !COMMONS_NOT_A_LOGO.test(title) && !!commonsImage(page)
      })
      .sort((a, b) => {
        const aTitle = a.title ?? ''
        const bTitle = b.title ?? ''
        return (
          (/logo/i.test(bTitle) ? 1 : 0) - (/logo/i.test(aTitle) ? 1 : 0) ||
          (/\.svg$/i.test(bTitle) ? 1 : 0) - (/\.svg$/i.test(aTitle) ? 1 : 0)
        )
      })[0]
    const logo = best ? commonsImage(best) : null
    if (logo) return { ...mark, logo }
  }
  return mark
}

async function tvMazeNetwork(want: Want): Promise<StudioMark | null> {
  if (want.kind === 'movie') return null
  let show: TvMazeShow | null = null
  if (want.imdb) {
    show = await publicJson<TvMazeShow>(
      `${TVMAZE_API}/lookup/shows?imdb=${encodeURIComponent(want.imdb)}`,
    )
  } else if (want.title) {
    const cleaned = cleanTitleQuery(want.title, want.year)
    for (const query of searchQueries(cleaned.title, cleaned.year)) {
      const results = await publicJson<TvMazeSearchResult[]>(
        `${TVMAZE_API}/search/shows?q=${encodeURIComponent(query)}`,
      )
      const best = (results ?? [])
        .map((result) => ({
          show: result.show,
          score: scoreMediaTitle(
            cleaned.title,
            result.show?.name ?? '',
            cleaned.year,
            result.show?.premiered?.slice(0, 4) ?? undefined,
          ),
        }))
        .filter((entry) => entry.score >= 0.65 && (entry.show?.network?.name || entry.show?.webChannel?.name))
        .sort((a, b) => b.score - a.score)[0]
      if (best?.show) {
        show = best.show
        break
      }
    }
  }
  return markForName(show?.network?.name || show?.webChannel?.name)
}

function metaName(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null
  if (Array.isArray(value)) {
    for (const entry of value) {
      const name = metaName(entry)
      if (name) return name
    }
    return null
  }
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  return metaName(record.name) ?? metaName(record.title) ?? metaName(record.label)
}

async function cinemetaStudioNetwork(want: Want): Promise<StudioMark | null> {
  if (!want.imdb) return null
  const kinds: Kind[] = want.kind ? [want.kind] : ['series', 'movie']
  for (const kind of kinds) {
    const body = await publicJson<CinemetaFullMeta>(
      `${CINEMETA_META}/${kind}/${encodeURIComponent(want.imdb)}.json`,
    )
    const meta = body?.meta
    if (!meta) continue
    const name = [
      meta.studio,
      meta.studios,
      meta.productionCompany,
      meta.production_company,
      meta.productionCompanies,
      meta.production_companies,
      meta.network,
      meta.webChannel,
      meta.networks,
      meta.distributor,
    ]
      .map(metaName)
      .find((value): value is string => !!value)
    const mark = markForName(name)
    if (mark) return mark
  }
  return null
}

/**
 * Nuvio's TMDB addon needs no key. It is the last name source when Wikidata, TVMaze and Cinemeta all miss:
 * its metadata names the network or company, and `markForName` + `commonsMark` turn that into a real logo.
 */
const TMDB_ADDON_META = 'https://94c8cb9f702d-tmdb-addon.baby-beamup.club/meta'
const ADDON_NAME_FIELDS = [
  'network',
  'networkName',
  'networks',
  'productionCompanies',
  'production_companies',
  'companies',
  'studio',
  'studios',
  'distributor',
  'distributors',
]

/** TMDB id from Cinemeta's own metadata, so the keyless addon can be asked when only an IMDb id is known. */
async function cinemetaTmdbId(want: Want): Promise<TmdbTitleId | null> {
  if (!want.imdb) return null
  const kinds: Kind[] = want.kind ? [want.kind, otherKind(want.kind)] : ['series', 'movie']
  for (const kind of kinds) {
    const body = await publicJson<CinemetaFullMeta>(
      `${CINEMETA_META}/${kind}/${encodeURIComponent(want.imdb)}.json`,
    )
    const id = body?.meta?.moviedb_id
    const value =
      typeof id === 'number' ? String(id) : typeof id === 'string' && /^\d+$/.test(id) ? id : null
    if (value) return { kind, id: value }
  }
  return null
}

async function addonStudioMark(want: Want): Promise<StudioMark | null> {
  const resolved = want.tmdb
    ? { kind: want.tmdb.kind === 'any' ? want.kind ?? 'series' : want.tmdb.kind, id: want.tmdb.id }
    : await cinemetaTmdbId(want)
  if (!resolved) return null
  const body = await publicJson<{ meta?: Record<string, unknown> }>(
    `${TMDB_ADDON_META}/${resolved.kind}/tmdb:${resolved.id}.json`,
  )
  const meta = body?.meta
  if (!meta) return null
  const name = ADDON_NAME_FIELDS.map((field) => metaName(meta[field])).find((value): value is string => !!value)
  if (!name) return null
  return commonsMark(name)
}

/** A Wikibase label is a name; a bare Q-id means the label service did not answer. */
const WIKIDATA_ID = /^Q\d+$/

async function wikidataStudioName(want: Want): Promise<StudioMark | null> {
  if (!want.imdb) return null
  // Both the entity and its label are projected: if the label service misses, `?co`/`?net` are still bound
  // and the row is skipped instead of silently settling the card as "no studio".
  const query = `SELECT ?co ?coLabel ?net ?netLabel WHERE {
  ?title wdt:P345 "${want.imdb}" .
  OPTIONAL { ?title wdt:P272 ?co . }
  OPTIONAL { ?title wdt:P449 ?net . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,en-gb". }
}`
  try {
    const rows = await sparql(query)
    const label = (value?: string): string | null => {
      const trimmed = value?.trim()
      return trimmed && !WIKIDATA_ID.test(trimmed) ? trimmed : null
    }
    const names = [
      ...new Set(
        rows
          .flatMap((row) => {
            const co = label(row.coLabel?.value)
            const net = label(row.netLabel?.value)
            return want.kind === 'series' ? [net, co] : [co, net]
          })
          .filter((name): name is string => !!name),
      ),
    ]
    if (!names.length) return null
    // Known network/studio first, then whatever Wikidata listed.
    return commonsMark(names.find((name) => canonicalMajor(name)) ?? names[0])
  } catch {
    // The remaining keyless sources are enough to keep cards attributed.
  }
  return null
}

function keylessMarkKey(want: Want): string {
  const cleaned = cleanTitleQuery(want.title ?? '', want.year)
  return `${want.kind ?? 'any'}:${want.imdb ?? normalizeTitle(cleaned.title)}:${cleaned.year ?? ''}`
}

async function keylessStudioMark(want: Want): Promise<StudioMark | null> {
  const key = keylessMarkKey(want)
  const cached = keylessMarkCache.get(key)
  if (cached && cached.expiresAt > Date.now()) return cached.mark
  const active = keylessMarkInFlight.get(key)
  if (active) return active

  const request = (async () => {
    // Wikidata answers for series too now: a P449 network (Netflix, HBO, Warner Bros. Television) is the
    // brand a card should show, and TVMaze does not know every catalogue entry.
    const [wikidata, network, addon, cinemeta, anime] = await Promise.all([
      wikidataStudioName(want),
      tvMazeNetwork(want),
      addonStudioMark(want),
      cinemetaStudioNetwork(want),
      want.title ? anilistTitle(want.title, want.year) : Promise.resolve(null),
    ])
    // AniList is the anime studio source: Wikidata often names a licensor and Cinemeta has no company.
    const animeMark = anime?.studios.length ? markForName(anime.studios[0]) : null
    const ordered =
      want.kind === 'series'
        ? [wikidata, network, addon, cinemeta, animeMark]
        : [network, wikidata, addon, animeMark, cinemeta]
    // A name-only answer is not final: keep looking for a source that carries a logo, and fall back to the
    // first named mark only when every source (and its Commons lookup) has no file.
    let fallback: StudioMark | null = null
    for (const mark of ordered) {
      if (!mark?.name) continue
      const resolved = mark.logo ? mark : await commonsMark(mark.name)
      if (resolved?.logo) return resolved
      fallback ??= resolved ?? mark
    }
    return fallback
  })().then((mark) => {
    keylessMarkCache.delete(key)
    keylessMarkCache.set(key, {
      mark,
      expiresAt: Date.now() + (mark?.logo ? CACHE_TTL_MS : MISS_TTL_MS),
    })
    while (keylessMarkCache.size > CACHE_LIMIT) {
      const oldest = keylessMarkCache.keys().next().value
      if (oldest) keylessMarkCache.delete(oldest)
    }
    return mark
  }).finally(() => {
    keylessMarkInFlight.delete(key)
  })

  keylessMarkInFlight.set(key, request)
  return request
}

function record(rows: Binding[]): Map<string, Binding[]> {
  const out = new Map<string, Binding[]>()
  for (const row of rows) {
    const id = row.id?.value
    if (!id) continue
    const list = out.get(id)
    if (list) list.push(row)
    else out.set(id, [row])
  }
  return out
}

/** Company, then distributor, then network - whichever of them actually has a logo file. */
const CANDIDATES: [string, string][] = [
  ['coLabel', 'logo'],
  ['distLabel', 'distLogo'],
  ['netLabel', 'netLogo'],
]

/** A series is branded by its network first; a film by its production company. */
const SERIES_CANDIDATES: [string, string][] = [
  ['netLabel', 'netLogo'],
  ['coLabel', 'logo'],
  ['distLabel', 'distLogo'],
]

function pick(rows: Binding[], kind?: Kind): StudioMark | null {
  let firstNamed: StudioMark | null = null
  for (const [labelKey, logoKey] of kind === 'series' ? SERIES_CANDIDATES : CANDIDATES) {
    // A known major outranks an alphabetically earlier LLC, and the order stays stable across launches.
    const named = rows
      .filter((row) => row[labelKey]?.value)
      .sort((a, b) => {
        const aMajor = canonicalMajor(a[labelKey]!.value) ? 1 : 0
        const bMajor = canonicalMajor(b[labelKey]!.value) ? 1 : 0
        return bMajor - aMajor || a[labelKey]!.value.localeCompare(b[labelKey]!.value)
      })
    for (const row of named) {
      const name = row[labelKey]!.value
      const major = canonicalMajor(name)
      if (major) {
        // Local art wins; otherwise keep the Wikidata P154 file so the card shows the real logo. The
        // `analyzeLogoStyle` pass now leaves coloured emblems authored, so this cannot flatten a red disc.
        const remote = row[logoKey]?.value ? secure(row[logoKey]!.value) : undefined
        return major.logo || !remote ? major : { ...major, logo: remote }
      }
      const logo = MANUAL_STUDIOS[normalizeTitle(name)] ?? row[logoKey]?.value
      firstNamed ??= { name }
      if (logo) return { name, logo: secure(logo) }
    }
  }
  return firstNamed
}

function ids(wants: Want[]) {
  return {
    movie: [...new Set(wants.filter((w) => w.tmdb?.kind === 'movie' || w.tmdb?.kind === 'any').map((w) => w.tmdb!.id))],
    series: [...new Set(wants.filter((w) => w.tmdb?.kind === 'series' || w.tmdb?.kind === 'any').map((w) => w.tmdb!.id))],
    imdb: [...new Set(wants.map((w) => w.imdb).filter((id): id is string => !!id))],
  }
}

/** One SPARQL round for a whole batch. `null` means the request failed (nothing is cached then). */
async function lookup(wants: Want[]): Promise<Map<string, StudioMark | null> | null> {
  const { movie, series, imdb } = ids(wants)
  if (!movie.length && !series.length && !imdb.length) return new Map()

  try {
    const [movieRows, seriesRows, imdbRows] = await Promise.all([
      movie.length ? sparql(idsQuery('P4947', movie)) : [],
      series.length ? sparql(idsQuery('P4983', series)) : [],
      imdb.length ? sparql(idsQuery('P345', imdb)) : [],
    ])
    const byMovie = record(movieRows)
    const bySeries = record(seriesRows)
    const byImdb = record(imdbRows)

    const out = new Map<string, StudioMark | null>()
    for (const want of wants) {
      const rows = want.tmdb
        ? want.tmdb.kind === 'series'
          ? bySeries.get(want.tmdb.id)
          : want.tmdb.kind === 'movie'
            ? byMovie.get(want.tmdb.id)
            : (byMovie.get(want.tmdb.id) ?? bySeries.get(want.tmdb.id))
        : want.imdb
          ? byImdb.get(want.imdb)
          : undefined
      out.set(want.key, rows ? pick(rows, want.kind) : null)
    }
    return out
  } catch {
    return null
  }
}

async function flush() {
  const batch = [...pending.values()]
  pending.clear()
  if (!batch.length) return

  // Resolve a title to both an IMDb id and type so keyless network/meta lookups work even with a TMDB key.
  const withIds = await Promise.all(
    batch.map(async (want) => {
      if (!want.title || (want.imdb && want.kind)) return want
      const match = await searchCinemetaTitle(
        want.title,
        want.kind ? [want.kind, otherKind(want.kind)] : ['movie', 'series'],
        want.year,
      )
      if (!match) return want
      return {
        ...want,
        imdb: want.imdb ?? match.id ?? undefined,
        kind: want.kind ?? match.kind,
      }
    }),
  )

  const tmdbMarksPromise = Promise.all(
    withIds.map((want) =>
      Promise.race([
        tmdbStudioMark(want),
        new Promise<null>((resolve) => window.setTimeout(() => resolve(null), TMDB_MERGE_BUDGET_MS)),
      ]),
    ),
  )
  let resolved = await lookup(withIds)
  if (!resolved) {
    // A whole batch comes back null when one of its three SPARQL calls finally fails (a cold cache on the
    // box, a 429 while several rows resolve at once), and that used to settle every mark in the row as
    // "no studio" until the next remount - which is how a card like Attack on Titan loses its mark while
    // its neighbours keep theirs. One retry after a beat costs nothing and is not cached, so a genuine
    // outage still retries on the next mount.
    await new Promise((resolve) => setTimeout(resolve, 1200))
    resolved = await lookup(withIds)
  }
  if (!resolved) resolved = new Map(withIds.map((want) => [want.key, null]))

  // Second chance for a title whose lookup found nothing. This covers a slide cached before this feature
  // (its key is only `nuvio-<tmdb id>`, and Wikidata's TMDB properties lag behind new shows) AND a title
  // search that guessed the wrong type: the first pass tries the film, so an anime that is also a live-action
  // film (`Attack on Titan`) resolved to the film's id, found no studio there and stopped. Title-keyed wants
  // retry the other type and ignore the id they already tried.
  const misses = withIds.filter((want) => !resolved.get(want.key) && want.title && !parseIdKey(want.key))
  if (misses.length) {
    const retried = await Promise.all(
      misses.map(async (want) => {
        const order: Kind[] = want.kind ? [otherKind(want.kind)] : ['series', 'movie']
        for (const type of order) {
          const imdb = await searchImdbId(want.title!, [type], want.year)
          if (imdb && imdb !== want.imdb) return { ...want, imdb, kind: type, tmdb: undefined } as Want
        }
        return null
      }),
    )
    const second = retried.filter((want): want is Want => want !== null)
    if (second.length) {
      const again = await lookup(second)
      if (again) {
        for (const want of second) {
          const found = again.get(want.key)
          if (found) resolved.set(want.key, found)
        }
      }
    }
  }

  // A mark with a name but no file still gets its graphic logo before a pill is considered: local brands
  // already carry one, so this fills a Wikidata/TVMaze/Cinemeta name from Commons. A miss keeps the pill.
  await Promise.all(
    [...resolved.entries()].map(async ([key, mark]) => {
      if (!mark || mark.logo) return
      const enriched = await commonsMark(mark.name)
      if (enriched?.logo) resolved.set(key, { ...mark, logo: enriched.logo })
    }),
  )

  // Swap each mark to its direct rendition so the white/colour probe can actually read the pixels; a
  // mark whose file could not be resolved keeps the `Special:FilePath` URL and simply stays as authored.
  await Promise.all(
    [...resolved.entries()].map(async ([key, mark]) => {
      if (!mark?.logo) return
      const direct = await directThumb(mark.logo)
      if (direct) resolved.set(key, { ...mark, logo: direct })
    }),
  )

  const tmdbMarks = await tmdbMarksPromise
  for (let index = 0; index < withIds.length; index++) {
    const want = withIds[index]
    const wikidataMark = resolved.get(want.key) ?? null
    const tmdbMark = tmdbMarks[index]
    if (!tmdbMark) continue
    if (!wikidataMark) {
      resolved.set(want.key, tmdbMark)
      continue
    }
    const primary = wikidataMark.logo ?? tmdbMark.logo
    // A direct TMDB company/network logo comes before a secondary Commons file from Wikidata.
    const alternatives = [
      ...(tmdbMark.logo ? [tmdbMark.logo] : []),
      ...(tmdbMark.logoFallbacks ?? []),
      ...(wikidataMark.logoFallbacks ?? []),
    ]
    resolved.set(want.key, {
      ...wikidataMark,
      logo: primary,
      logoFallbacks: [...new Set(alternatives.filter((url) => url !== primary))].slice(0, MAX_LOGO_FALLBACKS),
    })
  }

  const discoveredMarks = await Promise.all(
    withIds.map((want) => (resolved!.get(want.key) ? null : keylessStudioMark(want))),
  )
  for (let index = 0; index < withIds.length; index++) {
    const mark = discoveredMarks[index]
    if (mark) resolved.set(withIds[index].key, mark)
  }

  // Every waiter, not one per key: the hero badge and a card's own mark (or the Taste pedestal and its
  // card) ask for the SAME studio, and dropping the duplicates left those components unanswered forever.
  for (const want of batch) {
    const mark = resolved.get(want.key) ?? null
    remember(want.key, mark)
    const callbacks = waiters.get(want.key) ?? []
    waiters.delete(want.key)
    for (const settle of callbacks) settle(mark)
  }
  if (pending.size) scheduleFlush()
}

/**
 * Studio for a title. `idKey` is `imdb:<tt id>` or `<movie|series|any>:<tmdb id>` when the caller knows
 * one (trending slides, Taste picks, a Nuvio resume intent); otherwise the title itself is resolved
 * through Cinemeta first. `undefined` means lookup pending; `null` means a confirmed miss, so provider
 * branding is only shown after the keyless studio/network fallbacks have completed.
 */
export function useStudioMark(
  idKey?: string | null,
  title?: string,
  kind?: Kind,
  year?: string,
): StudioMark | null | undefined {
  const key = cacheKey(idKey, title, kind, year)
  const manual = manualMark(idKey, title)
  const initialMark = manual ?? (key ? undefined : null)
  const [state, setState] = useState<{ key: string | null; mark: StudioMark | null | undefined }>(() => ({
    key,
    mark: initialMark,
  }))
  const mark = state.key === key ? state.mark : initialMark

  useEffect(() => {
    if (manual) {
      setState({ key, mark: manual })
      return
    }
    if (!key) {
      setState({ key: null, mark: null })
      return
    }
    const known = stored()[key]
    if (known && known.expiresAt > Date.now()) {
      setState({ key, mark: known.mark })
      return
    }
    if (known) {
      delete stored()[key]
      scheduleCacheWrite()
    }
    setState({ key, mark: undefined })
    let live = true
    enqueue({
      key,
      ...(parseIdKey(idKey) ?? {}),
      title,
      kind,
      year,
      settle: (next) => {
        if (live) setState({ key, mark: next })
      },
    })
    return () => {
      live = false
    }
  }, [key, idKey, title, kind, year, manual])

  return mark
}
