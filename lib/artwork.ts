'use client'

import { useEffect, useState } from 'react'
import {
  cleanTitleQuery,
  findCinemetaMatch,
  normalizeMediaTitle,
  scoreMediaTitle,
  type CinemetaKind,
} from '@/lib/cinemeta'
import { anilistTitle } from '@/lib/anilist'
import {
  readLogoCandidates,
  rememberLogoCandidates,
  secureLogoUrl,
  tmdbLogoUrl,
  type CachedLogoCandidates,
} from '@/lib/logo-resolver'

/**
 * Multi-source artwork for a title, on top of what the launcher already renders.
 *
 * Supplied catalog and Watch Next logos remain the first-render source. This module discovers more
 * candidates in the background so a failed source has a bounded fallback chain.
 *
 * Sources, in the order they are preferred:
 *
 *   logo      title/Cinemeta + Metahub -> TMDB logo -> Fanart.tv -> TheTVDB ClearLogo (type 23)
 *   backdrop  TMDB textless backdrop     -> TheTVDB background (type 3) -> Fanart movie/showbackground
 *   poster    TMDB poster                -> TheTVDB poster (type 2)     -> Fanart {movie,tv}poster
 *
 * Fanart and TMDB are asked in PARALLEL and merged by that priority, so covering both costs one round
 * trip rather than two. TheTVDB is only asked when a slot is still empty; it needs a one-off login (its
 * v4 API wants a Bearer JWT) which is cached for 25 days.
 *
 * Keys live in `.env.local` as `NEXT_PUBLIC_*` and are therefore inlined into the client bundle at
 * build time - a static export has no server to hide them behind. Cinemeta and Metahub work without
 * API keys.
 *
 * IDs are bridged with what the box already has: `imdb:tt...` / `<movie|series|any>:<tmdb id>` from
 * `studioKey`. An IMDb id is resolved through TMDB `/find`, and a series' TVDB id through TMDB
 * `/external_ids`, which is what Fanart's TV endpoint and TheTVDB both key on.
 *
 * Positive and short-lived miss results are cached in `launcher.artwork.v10`; logo candidates are six URLs from four providers at most.
 */

type ArtKind = 'movie' | 'series'
/** Every field is optional: callers fall back per-slot, not per-title. */
export type ArtSet = {
  logo?: string
  logoCandidates?: string[]
  backdrop?: string
  backdropCandidates?: string[]
  poster?: string
}

const TMDB_API = 'https://api.themoviedb.org/3'
const TMDB_IMG = 'https://image.tmdb.org/t/p'
const FANART_API = 'https://webservice.fanart.tv/v3'
const TVDB_API = 'https://api4.thetvdb.com/v4'

const TMDB_KEY = process.env.NEXT_PUBLIC_TMDB_API_KEY ?? ''
const FANART_KEY = process.env.NEXT_PUBLIC_FANART_API_KEY ?? ''
const TVDB_KEY = process.env.NEXT_PUBLIC_THETVDB_API_KEY ?? ''

const CACHE_KEY = 'launcher.artwork.v10'
const LEGACY_CACHE_KEYS = [
  'launcher.artwork.v1',
  'launcher.artwork.v2',
  'launcher.artwork.v3',
  'launcher.artwork.v4',
  'launcher.artwork.v5',
  'launcher.artwork.v6',
  'launcher.artwork.v7',
  'launcher.artwork.v8',
  'launcher.artwork.v9',
]
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const MISS_TTL_MS = 3 * 60 * 1000
const TITLE_MISS_TTL_MS = 3 * 60 * 1000
const CACHE_LIMIT = 200
const FLUSH_MS = 60
const TIMEOUT_MS = 4000
const NAVIGATION_SETTLE_MS = 220
/** At most six distinct logo URLs per title: one per provider first, then extra links if needed. */
const MAX_LOGO_CANDIDATES = 6
const METAHUB_HOST = 'https://images.metahub.space'
const METAHUB_LOGO = `${METAHUB_HOST}/logo/medium`
const METAHUB_LOGO_LARGE = `${METAHUB_HOST}/logo/large`
const METAHUB_BACKGROUND_LARGE = `${METAHUB_HOST}/background/large`
const METAHUB_BACKGROUND_MEDIUM = `${METAHUB_HOST}/background/medium`
const CINEMETA_META = 'https://v3-cinemeta.strem.io/meta'
const TVMAZE_SEARCH = 'https://api.tvmaze.com/search/shows'
const TVDB_TOKEN_KEY = 'launcher.tvdb.token'
const TVDB_TOKEN_TTL_MS = 25 * 24 * 60 * 60 * 1000

const TMDB_KEY_RE = /^(movie|series|any):(\d+)$/
const IMDB_KEY_RE = /^imdb:(tt\d+)$/i

type CacheEntry = { set: ArtSet | null; expiresAt: number }
type Sets = Record<string, CacheEntry>
type LookupKind = ArtKind | 'any'

let sets: Sets | null = null
let storageWriteTimer: number | null = null

function stored(): Sets {
  if (sets) return sets
  if (typeof window === 'undefined') {
    sets = {}
    return sets
  }
  try {
    for (const key of LEGACY_CACHE_KEYS) window.localStorage.removeItem(key)
    const parsed = JSON.parse(window.localStorage.getItem(CACHE_KEY) ?? '{}') as { sets?: Sets }
    if (parsed?.sets) {
      sets = Object.fromEntries(
        Object.entries(parsed.sets).filter(([, entry]) => entry && typeof entry.expiresAt === 'number' && entry.expiresAt > Date.now()),
      )
      return sets
    }
  } catch {
    // No storage or an older blob: start clean and rewrite it on the first result.
  }
  sets = {}
  return sets
}

function metahubBackdrops(imdb?: string): string[] {
  return imdb
    ? [`${METAHUB_BACKGROUND_LARGE}/${imdb}/img`, `${METAHUB_BACKGROUND_MEDIUM}/${imdb}/img`]
    : []
}

function completeBackdropSet(set: ArtSet, imdb?: string): ArtSet {
  const backdropCandidates = [
    ...(set.backdropCandidates ?? []),
    ...(set.backdrop ? [set.backdrop] : []),
    ...metahubBackdrops(imdb),
  ]
  const uniqueBackdrops = [...new Set(backdropCandidates)]
  return {
    ...set,
    backdrop: set.backdrop ?? uniqueBackdrops[0],
    backdropCandidates: uniqueBackdrops,
  }
}

export function cardBackdropUrl(url?: string | null): string | null {
  if (!url) return null
  return url.replace('/fanart/', '/bigpreview/')
}

export function useImageFallback(sourceUrls: Array<string | null | undefined>) {
  const sources = [...new Set(sourceUrls.filter((url): url is string => !!url && url !== '/placeholder.svg'))]
  const [failed, setFailed] = useState<Set<string>>(() => new Set())
  const src = sources.find((source) => !failed.has(source)) ?? '/placeholder.svg'

  return {
    src,
    onError: () => {
      if (src === '/placeholder.svg') return
      setFailed((previous) => new Set(previous).add(src))
    },
  }
}

function keyedLogo(url?: string): boolean {
  return !!url && /(?:image\.tmdb\.org|fanart\.tv|thetvdb\.com)/i.test(url)
}

function remember(key: string, set: ArtSet | null) {
  const store = stored()
  // A Metahub-only (or logo-less) set may be the result of a transient keyed-provider failure. Keep it
  // briefly so the next mount tries TMDB/Fanart/TVDB again instead of pinning a 404 for a week.
  const retrySoon = !keyedLogo(set?.logo) && !(set?.logoCandidates ?? []).some(keyedLogo)
  store[key] = { set, expiresAt: Date.now() + (set ? (retrySoon ? TITLE_MISS_TTL_MS : CACHE_TTL_MS) : MISS_TTL_MS) }
  const keys = Object.keys(store)
  // Insertion-ordered: drop the oldest titles so a long session stays bounded.
  if (keys.length > CACHE_LIMIT) for (const old of keys.slice(0, keys.length - CACHE_LIMIT)) delete store[old]
  if (storageWriteTimer) window.clearTimeout(storageWriteTimer)
  storageWriteTimer = window.setTimeout(() => {
    storageWriteTimer = null
    const flush = () => {
      try {
        window.localStorage.setItem(CACHE_KEY, JSON.stringify({ sets: stored() }))
      } catch {
        // The in-memory cache still covers this session.
      }
    }
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(flush, { timeout: 750 })
    else flush()
  }, FLUSH_MS)
}

type Ids = { tmdb?: { kind: LookupKind; id: string }; imdb?: string }

function parseIdKey(key?: string | null): Ids | null {
  if (!key) return null
  const tmdb = TMDB_KEY_RE.exec(key)
  if (tmdb) return { tmdb: { kind: tmdb[1] as LookupKind, id: tmdb[2] } }
  const imdb = IMDB_KEY_RE.exec(key)
  return imdb ? { imdb: imdb[1] } : null
}

function cacheKey(idKey?: string | null): string | null {
  return parseIdKey(idKey) ? (idKey as string) : null
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T | null> {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ TMDB */

type TmdbImage = { file_path?: string; iso_639_1?: string | null; vote_average?: number; vote_count?: number }
type TmdbImages = { logos?: TmdbImage[]; backdrops?: TmdbImage[]; posters?: TmdbImage[] }

/** Logos read best in English, then Japanese (anime), then a language-neutral file. */
const LANG_FIRST: (string | null)[] = ['en', 'ja', null]
/** Emergency fallback order when a title has zero textless posters/backdrops. */
const LANG_FALLBACK: (string | null)[] = ['en', 'ja']

function rank(list: TmdbImage[]): TmdbImage | null {
  return (
    list
      .slice()
      .sort((a, b) => (b.vote_average ?? 0) - (a.vote_average ?? 0) || (b.vote_count ?? 0) - (a.vote_count ?? 0))[0] ??
    null
  )
}

function ranked(list: TmdbImage[]): TmdbImage[] {
  return list
    .slice()
    .sort((a, b) => (b.vote_average ?? 0) - (a.vote_average ?? 0) || (b.vote_count ?? 0) - (a.vote_count ?? 0))
}

function allBest(list: TmdbImage[] | undefined, order: (string | null)[], preferSvg = false): TmdbImage[] {
  if (!list?.length) return []
  const found: TmdbImage[] = []
  for (const lang of order) {
    const cohort = ranked(list.filter((img) => (img.iso_639_1 || null) === lang && img.file_path))
    if (!cohort.length) continue
    if (preferSvg) {
      const svg = cohort.filter((img) => /\.svg$/i.test(img.file_path!))
      found.push(...svg, ...cohort.filter((img) => !/\.svg$/i.test(img.file_path!)))
    } else {
      found.push(...cohort)
    }
  }
  return [...new Map(found.map((image) => [image.file_path!, image])).values()]
}

function isTextless(image: TmdbImage): boolean {
  return image.iso_639_1 == null || image.iso_639_1 === ''
}

/**
 * Strict textless-first selection: when any textless image exists, every language-tagged poster or
 * backdrop is excluded. A language-tagged image is only an emergency fallback for titles with zero
 * textless artwork.
 */
function textlessFirst(list: TmdbImage[] | undefined, fallbackOrder: (string | null)[]): TmdbImage[] {
  const images = (list ?? []).filter((image) => !!image.file_path)
  const textless = images.filter(isTextless)
  if (textless.length) return ranked(textless)
  const fallback = allBest(images, fallbackOrder)
  return fallback.length ? fallback : ranked(images)
}

function best(list: TmdbImage[] | undefined, order: (string | null)[], preferSvg = false): TmdbImage | null {
  return allBest(list, order, preferSvg)[0] ?? null
}

async function tmdbFind(imdb: string): Promise<{ kind: ArtKind; id: string } | null> {
  const body = await getJson<{ movie_results?: { id?: number }[]; tv_results?: { id?: number }[] }>(
    `${TMDB_API}/find/${imdb}?external_source=imdb_id&api_key=${TMDB_KEY}`,
  )
  // Series first: an anime that is also a live-action film (Attack on Titan) resolves to its show.
  const tv = body?.tv_results?.[0]?.id
  const movie = body?.movie_results?.[0]?.id
  if (tv) return { kind: 'series', id: String(tv) }
  if (movie) return { kind: 'movie', id: String(movie) }
  return null
}

type TmdbSearchResult = {
  id?: number
  title?: string
  name?: string
  release_date?: string
  first_air_date?: string
}

/**
 * Keyless title search for the cases `/find` cannot bridge: a new release whose IMDb id is not linked
 * yet, or an IMDb id that TMDB maps to the wrong kind (a series found as a same-named movie). The
 * exact/proximate title score keeps an unrelated result from supplying the wordmark.
 */
async function tmdbSearchTitle(
  title: string,
  kind: LookupKind,
  year?: string,
): Promise<{ kind: ArtKind; id: string } | null> {
  const scopes: ArtKind[] = kind === 'any' ? ['series', 'movie'] : [kind]
  let best: { kind: ArtKind; id: string; score: number } | null = null
  for (const scope of scopes) {
    const endpoint = scope === 'series' ? 'tv' : 'movie'
    const body = await getJson<{ results?: TmdbSearchResult[] }>(
      `${TMDB_API}/search/${endpoint}?query=${encodeURIComponent(title)}&include_adult=false&api_key=${TMDB_KEY}`,
    )
    for (const result of body?.results ?? []) {
      const name = scope === 'series' ? result.name : result.title
      const date = scope === 'series' ? result.first_air_date : result.release_date
      if (!result.id || !name || !title) continue
      const score = scoreMediaTitle(title, name, year, date?.slice(0, 4))
      if (score >= 0.7 && (!best || score > best.score)) {
        best = { kind: scope, id: String(result.id), score }
      }
    }
  }
  return best ? { kind: best.kind, id: best.id } : null
}

async function tmdbArt(id: string, kind: LookupKind): Promise<{ set: ArtSet; kind: ArtKind } | null> {
  // `any` only exists for slides cached before the studio key carried a type: try both, show first.
  const kinds: ArtKind[] = kind === 'any' ? ['series', 'movie'] : [kind]
  for (const candidate of kinds) {
    const scope = candidate === 'movie' ? 'movie' : 'tv'
    const body = await getJson<TmdbImages>(
      `${TMDB_API}/${scope}/${id}/images?include_image_language=null,en&api_key=${TMDB_KEY}`,
    )
    if (!body) continue
    const logo = best(body.logos, LANG_FIRST, true)
    const backdropImages = textlessFirst(body.backdrops, LANG_FALLBACK)
    const backdrop = backdropImages[0] ?? null
    const poster = textlessFirst(body.posters, LANG_FALLBACK)[0] ?? null
    const set: ArtSet = {}
    const logoCandidates = allBest(body.logos, LANG_FIRST, true)
      .map((image) => image.file_path)
      .filter((path): path is string => !!path)
      .slice(0, 12)
      .map((path) => tmdbLogoUrl(path, 'w500'))
      .filter((url): url is string => !!url)
    if (logo?.file_path) {
      set.logo = tmdbLogoUrl(logo.file_path, 'w500') ?? undefined
      set.logoCandidates = logoCandidates
    }
    const backdropCandidates = backdropImages
      .map((image) => image.file_path)
      .filter((path): path is string => !!path)
      .slice(0, 12)
      .map((path) => `${TMDB_IMG}/w1280${path}`)
    if (backdrop?.file_path) {
      set.backdrop = `${TMDB_IMG}/w1280${backdrop.file_path}`
      set.backdropCandidates = backdropCandidates
    }
    if (poster?.file_path) set.poster = `${TMDB_IMG}/w500${poster.file_path}`
    if (Object.keys(set).length) return { set, kind: candidate }
  }
  return null
}

/* --------------------------------------------------------------- Fanart.tv */

type FanartImage = { url?: string; lang?: string; likes?: string }
type FanartBody = Record<string, FanartImage[] | undefined>

const FANART_LANG = ['en', 'ja', '00']

function fanartPick(list: FanartImage[] | undefined): string | null {
  if (!list?.length) return null
  const softer = (a: FanartImage, b: FanartImage) => Number(b.likes ?? 0) - Number(a.likes ?? 0)
  for (const lang of FANART_LANG) {
    const cohort = list.filter((img) => (img.lang ?? '00') === lang && img.url)
    if (cohort.length) return cohort.slice().sort(softer)[0].url!
  }
  const any = list.filter((img) => img.url).slice().sort(softer)[0]
  return any?.url ?? null
}

function fanartCandidates(list: FanartImage[] | undefined): string[] {
  if (!list?.length) return []
  const sortedByLikes = (items: FanartImage[]) =>
    items.filter((image) => image.url).slice().sort((a, b) => Number(b.likes ?? 0) - Number(a.likes ?? 0))
  const preferred = FANART_LANG.flatMap((lang) =>
    sortedByLikes(list.filter((image) => (image.lang ?? '00') === lang)),
  )
  const rest = sortedByLikes(list.filter((image) => !FANART_LANG.includes(image.lang ?? '00')))
  return [...preferred, ...rest].map((image) => image.url!).slice(0, 12)
}

async function fanartArt(tmdbId: string, tvdbId: string | null, kind: ArtKind): Promise<ArtSet | null> {
  if (!FANART_KEY) return null
  // Fanart keys films by TMDB id and shows by TVDB id; a show without one cannot be asked.
  const scope = kind === 'movie' ? `movies/${tmdbId}` : tvdbId ? `tv/${tvdbId}` : null
  if (!scope) return null
  const body = await getJson<FanartBody>(`${FANART_API}/${scope}?api_key=${FANART_KEY}`)
  if (!body) return null
  const logoCandidates = [
    ...fanartCandidates(body[kind === 'movie' ? 'hdmovielogo' : 'hdtvlogo']),
    ...fanartCandidates(body[kind === 'movie' ? 'movielogo' : 'tvlogo']),
  ]
  const logo = logoCandidates[0] ?? null
  // Fanart's background and wide-thumb categories are clean textless artwork; rank both ahead of any
  // poster/Cinemeta fallback because the card prints its own ClearLogo over the image.
  const backdropList = [
    ...fanartCandidates(body[kind === 'movie' ? 'moviebackground' : 'showbackground']),
    ...fanartCandidates(body[kind === 'movie' ? 'moviethumb' : 'tvthumb']),
  ]
  const uniqueBackdropList = [...new Set(backdropList)].slice(0, 12)
  const backdrop = uniqueBackdropList[0] ?? null
  const poster = fanartPick(body[kind === 'movie' ? 'movieposter' : 'tvposter'])
  const set: ArtSet = {}
  if (logo) {
    set.logo = logo
    set.logoCandidates = [...new Set(logoCandidates)]
  }
  if (backdrop) {
    set.backdrop = backdrop
    set.backdropCandidates = uniqueBackdropList
  }
  if (poster) set.poster = poster
  return Object.keys(set).length ? set : null
}

/* ------------------------------------------------------------------ TheTVDB */

type TvdbArtwork = { image?: string; type?: number; language?: string | null; score?: number }

let tvdbToken: string | null = null
let tvdbExpiry = 0

async function tvdbAuth(): Promise<string | null> {
  if (!TVDB_KEY) return null
  if (tvdbToken && Date.now() < tvdbExpiry) return tvdbToken
  try {
    const cached = JSON.parse(window.localStorage.getItem(TVDB_TOKEN_KEY) ?? 'null') as
      | { token?: string; exp?: number }
      | null
    if (cached?.token && typeof cached.exp === 'number' && Date.now() < cached.exp) {
      tvdbToken = cached.token
      tvdbExpiry = cached.exp
      return tvdbToken
    }
  } catch {
    // No usable token: log in.
  }
  const body = await getJson<{ data?: { token?: string } }>(`${TVDB_API}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apikey: TVDB_KEY }),
  })
  const token = body?.data?.token
  if (!token) return null
  tvdbToken = token
  tvdbExpiry = Date.now() + TVDB_TOKEN_TTL_MS
  try {
    window.localStorage.setItem(TVDB_TOKEN_KEY, JSON.stringify({ token, exp: tvdbExpiry }))
  } catch {
    // The in-memory token still covers this session.
  }
  return token
}

async function tvdbArt(tvdbId: string | null, kind: ArtKind, imdb?: string): Promise<ArtSet | null> {
  const token = await tvdbAuth()
  if (!token) return null
  const auth = { headers: { Authorization: `Bearer ${token}` } }
  const scope: 'series' | 'movies' = kind === 'movie' ? 'movies' : 'series'

  let id = tvdbId
  if (!id && imdb) {
    // TheTVDB movie ids are not carried anywhere on the box, so bridge them through IMDb.
    const found = await getJson<{ data?: { series?: { id?: number }; movie?: { id?: number } }[] }>(
      `${TVDB_API}/search/remoteid/${imdb}`,
      auth,
    )
    const hit = found?.data?.[0]
    id = String((scope === 'movies' ? hit?.movie?.id : hit?.series?.id) ?? '')
  }
  if (!id) return null

  const body = await getJson<{ data?: { artworks?: TvdbArtwork[] } }>(`${TVDB_API}/${scope}/${id}/artworks`, auth)
  const list = body?.data?.artworks
  if (!list?.length) return null

  const byTypeCandidates = (type: number, textlessFirst = false): string[] => {
    const cohort = list.filter((art) => art.type === type && art.image)
    if (!cohort.length) return []
    const byScore = (items: TvdbArtwork[]) =>
      items.slice().sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    if (textlessFirst) {
      const neutral = byScore(cohort.filter((art) => !art.language || art.language === '00'))
      if (neutral.length) return [...new Set(neutral.map((art) => art.image!))].slice(0, 12)
    }
    const ordered: TvdbArtwork[] = []
    for (const lang of ['en', 'ja']) {
      ordered.push(...byScore(cohort.filter((art) => art.language === lang)))
    }
    ordered.push(...byScore(cohort.filter((art) => art.language !== 'en' && art.language !== 'ja')))
    return [...new Set(ordered.map((art) => art.image!))].slice(0, 12)
  }
  const byType = (type: number): string | null => byTypeCandidates(type)[0] ?? null

  const set: ArtSet = {}
  const logo = byType(23) // ClearLogo
  const backdropCandidates = byTypeCandidates(3, true) // Background (textless first)
  const backdrop = backdropCandidates[0] ?? null
  const poster = byType(2) // Poster
  if (logo) set.logo = logo
  if (backdrop) {
    set.backdrop = backdrop
    set.backdropCandidates = backdropCandidates
  }
  if (poster) set.poster = poster
  return Object.keys(set).length ? set : null
}

/* ------------------------------------------------------------------ resolve */

type Want = {
  key: string
  tmdb?: { kind: LookupKind; id: string }
  imdb?: string
  kind?: ArtKind
  title?: string
  year?: string
  primaryLogo?: string
  settle: (set: ArtSet | null) => void
}

type TitleLookup = { candidates: string[]; imdbId?: string; kind?: ArtKind }
type TvMazeResult = { show?: { name?: string; premiered?: string | null; externals?: { imdb?: string | null } } }

function otherKind(kind: ArtKind): ArtKind {
  return kind === 'movie' ? 'series' : 'movie'
}

function titleCacheKey(want: Want): string {
  const cleaned = cleanTitleQuery(want.title ?? '', want.year)
  return `${want.kind ?? 'any'}:${normalizeMediaTitle(cleaned.title)}:${cleaned.year ?? ''}`
}

async function tvMazeImdb(title: string, year?: string): Promise<string | null> {
  const cleaned = cleanTitleQuery(title, year)
  const results = await getJson<TvMazeResult[]>(`${TVMAZE_SEARCH}?q=${encodeURIComponent(cleaned.title)}`)
  if (!results?.length) return null
  const best = results
    .map((result) => ({
      result,
      score: scoreMediaTitle(
        cleaned.title,
        result.show?.name ?? '',
        cleaned.year,
        result.show?.premiered?.slice(0, 4) ?? undefined,
      ),
    }))
    .filter((entry) => entry.score >= 0.65 && entry.result.show?.externals?.imdb)
    .sort((a, b) => b.score - a.score)[0]
  return best?.result.show?.externals?.imdb?.match(/^tt\d+$/i)?.[0] ?? null
}

async function resolveTitleLookup(want: Want, knownImdb?: string): Promise<TitleLookup> {
  if (!want.title) return { candidates: [], imdbId: knownImdb }
  const cacheKey = titleCacheKey(want)
  const cached = readLogoCandidates(cacheKey)
  if (cached) {
    const imdbId = knownImdb ?? cached.imdbId
    const metahub = imdbId
      ? [`${METAHUB_LOGO}/${imdbId}/img`, `${METAHUB_LOGO_LARGE}/${imdbId}/img`]
      : []
    return {
      candidates: [...metahub, ...cached.candidates],
      imdbId,
      kind: cached.kind,
    }
  }

  const order: CinemetaKind[] = want.kind ? [want.kind, otherKind(want.kind)] : ['movie', 'series']
  let match = await findCinemetaMatch(want.title, order, want.year, !want.kind)
  if (!match?.id || !match.logo) {
    const alternateKind = match?.type ? otherKind(match.type) : (want.kind ? otherKind(want.kind) : 'series')
    const alternate = await findCinemetaMatch(
      want.title,
      [alternateKind],
      want.year,
      false,
      true,
    )
    if (alternate?.id && (!match?.id || alternate.logo || !match.logo)) match = alternate
  }
  let imdbId = knownImdb ?? match?.id ?? undefined
  if (!imdbId && (want.kind === 'series' || match?.type === 'series')) {
    imdbId = (await tvMazeImdb(want.title, want.year)) ?? undefined
  }

  let metaLogo: string | null = null
  if (imdbId) {
    const metaKinds: CinemetaKind[] = match?.type
      ? [match.type, otherKind(match.type)]
      : want.kind
        ? [want.kind, otherKind(want.kind)]
        : ['movie', 'series']
    for (const metaKind of metaKinds) {
      const meta = await getJson<{ meta?: { logo?: string } }>(
        `${CINEMETA_META}/${metaKind}/${encodeURIComponent(imdbId)}.json`,
      )
      metaLogo = secureLogoUrl(meta?.meta?.logo)
      if (metaLogo) break
    }
  }

  const candidates = [...new Set([
    ...(imdbId
      ? [`${METAHUB_LOGO}/${imdbId}/img`, `${METAHUB_LOGO_LARGE}/${imdbId}/img`]
      : []),
    secureLogoUrl(match?.logo),
    metaLogo,
  ].filter((url): url is string => !!url))]
  const entry: CachedLogoCandidates = {
    candidates,
    imdbId,
    kind: match?.type ?? want.kind,
    expiresAt: Date.now() + (candidates.length || imdbId ? CACHE_TTL_MS : TITLE_MISS_TTL_MS),
  }
  rememberLogoCandidates(cacheKey, entry)
  return {
    candidates,
    imdbId,
    kind: match?.type ?? want.kind,
  }
}

/**
 * Round-robin across provider groups in priority order, at most six unique URLs. A dead CDN therefore
 * steps to the next provider instead of walking a long list of links from the same one.
 */
function interleaveLogoCandidates(groups: string[][], limit = MAX_LOGO_CANDIDATES): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const longest = Math.max(0, ...groups.map((group) => group.length))
  for (let round = 0; round < longest && out.length < limit; round++) {
    for (const group of groups) {
      const url = group[round]
      if (!url || seen.has(url)) continue
      seen.add(url)
      out.push(url)
      if (out.length >= limit) break
    }
  }
  return out
}

async function resolveOne(want: Want): Promise<ArtSet | null> {
  const ids = parseIdKey(want.key)
  let tmdb = ids?.tmdb
  let imdb = ids?.imdb ?? want.imdb
  let titleCandidates: string[] = []
  let discoveredKind: ArtKind | undefined

  if (want.title && (!imdb || !want.primaryLogo)) {
    const title = await resolveTitleLookup(want, imdb)
    imdb = title.imdbId ?? imdb
    titleCandidates = title.candidates
    discoveredKind = title.kind
  } else if (imdb) {
    titleCandidates.push(
      `${METAHUB_LOGO}/${imdb}/img`,
      `${METAHUB_LOGO_LARGE}/${imdb}/img`,
    )
  }

  let mismatched: { kind: ArtKind; id: string } | null = null
  if (!tmdb && imdb && TMDB_KEY) {
    const found = await tmdbFind(imdb)
    if (found && (!want.kind || found.kind === want.kind)) tmdb = found
    else if (found) mismatched = found
  }
  // `/find` can miss a new title or return the wrong kind; ask the title index before giving up.
  if (!tmdb && TMDB_KEY && want.title) {
    const cleaned = cleanTitleQuery(want.title, want.year)
    const searched = await tmdbSearchTitle(cleaned.title, want.kind ?? discoveredKind ?? 'any', cleaned.year)
    if (searched) tmdb = searched
  }
  // If the title search also missed, keep the old bridge rather than dropping keyed artwork entirely.
  if (!tmdb && mismatched) tmdb = mismatched

  const kind: LookupKind = tmdb?.kind ?? want.kind ?? discoveredKind ?? 'any'
  const tmdbId = tmdb?.id ?? null
  const fanartKind: ArtKind | null = kind === 'any' ? null : kind

  let tvdbId: string | null = null
  if (tmdbId && TMDB_KEY && fanartKind === 'series') {
    const ext = await getJson<{ tvdb_id?: number | null }>(
      `${TMDB_API}/tv/${tmdbId}/external_ids?api_key=${TMDB_KEY}`,
    )
    if (ext?.tvdb_id) tvdbId = String(ext.tvdb_id)
  }

  const [fanart, tmdbResult] = await Promise.all([
    fanartKind && tmdbId ? fanartArt(tmdbId, tvdbId, fanartKind) : Promise.resolve(null),
    tmdbId && TMDB_KEY ? tmdbArt(tmdbId, kind) : Promise.resolve(null),
  ])

  const resolvedKind: ArtKind = tmdbResult?.kind ?? fanartKind ?? discoveredKind ?? 'movie'
  const out: ArtSet = {}
  const titleLogos = titleCandidates
  const tmdbLogos = tmdbResult?.set.logoCandidates ?? (tmdbResult?.set.logo ? [tmdbResult.set.logo] : [])
  const fanartLogos = fanart?.logoCandidates ?? (fanart?.logo ? [fanart.logo] : [])
  out.logoCandidates = interleaveLogoCandidates([titleLogos, tmdbLogos, fanartLogos])
  out.logo = out.logoCandidates[0]
  out.backdrop = tmdbResult?.set.backdrop ?? fanart?.backdrop
  out.poster = tmdbResult?.set.poster ?? fanart?.poster

  let tvdb: ArtSet | null = null
  if ((!out.logo || !out.backdrop || !out.poster) && TVDB_KEY) {
    tvdb = await tvdbArt(tvdbId, resolvedKind, imdb)
    if (tvdb) {
      if (tvdb.logo) {
        out.logoCandidates = interleaveLogoCandidates([titleLogos, tmdbLogos, fanartLogos, [tvdb.logo]])
        if (!out.logo) out.logo = out.logoCandidates[0]
      }
      if (!out.backdrop && tvdb.backdrop) out.backdrop = tvdb.backdrop
      if (!out.poster && tvdb.poster) out.poster = tvdb.poster
    }
  }

  out.backdropCandidates = [
    ...(tmdbResult?.set.backdropCandidates ?? (tmdbResult?.set.backdrop ? [tmdbResult.set.backdrop] : [])),
    ...(tvdb?.backdropCandidates ?? (tvdb?.backdrop ? [tvdb.backdrop] : [])),
    ...(fanart?.backdropCandidates ?? (fanart?.backdrop ? [fanart.backdrop] : [])),
    ...metahubBackdrops(imdb),
  ]
  if (!out.backdrop && want.title) {
    // Anime backdrops are often missing from TMDB textless/Fanart; AniList ships a wide banner and needs
    // no key. It runs only when the keyed sources left the slot empty.
    const anime = await anilistTitle(want.title, want.year)
    if (anime?.banner) {
      out.backdrop = anime.banner
      out.backdropCandidates = [...new Set([...(out.backdropCandidates ?? []), anime.banner])]
    }
  }
  const completed = completeBackdropSet(out, imdb)
  return completed.logo || completed.backdrop || completed.poster || completed.backdropCandidates?.length
    ? completed
    : null
}

/* ------------------------------------------------------------------- batching */

const pending = new Map<string, Want>()
const waiters = new Map<string, Array<(set: ArtSet | null) => void>>()
let timer: number | null = null
let idleHandle: number | null = null
let fallbackIdleTimer: number | null = null
let settleUntil = 0

function cancelScheduledFlush() {
  if (timer) window.clearTimeout(timer)
  timer = null
  if (idleHandle !== null && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idleHandle)
  idleHandle = null
  if (fallbackIdleTimer) window.clearTimeout(fallbackIdleTimer)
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

export function deferArtworkRequests() {
  settleUntil = Date.now() + NAVIGATION_SETTLE_MS
  scheduleFlush()
}

function enqueue(want: Want) {
  const existing = waiters.get(want.key)
  if (existing) {
    existing.push(want.settle)
    return
  }
  waiters.set(want.key, [want.settle])
  pending.set(want.key, want)
  scheduleFlush()
}

async function flush() {
  const batch = [...pending.values()]
  pending.clear()
  if (!batch.length) return

  await Promise.all(batch.map(async (want) => {
    // A failed title must not blank its neighbours: one miss just keeps the caller's own artwork.
    const set = await resolveOne(want).catch(() => null)
    remember(want.key, set)
    const callbacks = waiters.get(want.key) ?? []
    waiters.delete(want.key)
    for (const settle of callbacks) settle(set)
  }))
  if (pending.size) {
    scheduleFlush()
  }
}

/**
 * Extra artwork for a title, or `null`. Reads and network lookups happen only after mount.
 */
export function useArtwork(
  idKey?: string | null,
  kind?: ArtKind,
  title?: string,
  primaryLogo?: string,
  year?: string,
): ArtSet | null {
  const cleanedTitle = title ? cleanTitleQuery(title, year) : null
  const titleKey = cleanedTitle
    ? `title:${kind ?? 'any'}:${normalizeMediaTitle(cleanedTitle.title)}:${cleanedTitle.year ?? ''}`
    : null
  const key = cacheKey(idKey) ?? titleKey
  const [set, setSet] = useState<ArtSet | null>(null)

  useEffect(() => {
    if (!key) {
      setSet(null)
      return
    }
    const known = stored()[key]
    const imdb = parseIdKey(idKey)?.imdb
    if (known && known.expiresAt > Date.now()) {
      setSet(known.set ? completeBackdropSet(known.set, imdb) : imdb ? completeBackdropSet({}, imdb) : null)
      return
    }
    if (imdb) {
      const logo = `${METAHUB_LOGO}/${imdb}/img`
      const large = `${METAHUB_LOGO_LARGE}/${imdb}/img`
      setSet(completeBackdropSet({ logo, logoCandidates: [logo, large] }, imdb))
    }
    let live = true
    enqueue({
      key,
      ...(parseIdKey(idKey) ?? {}),
      kind,
      title,
      year,
      primaryLogo: secureLogoUrl(primaryLogo) ?? undefined,
      settle: (next) => {
        if (live) setSet(next)
      },
    })
    return () => {
      live = false
    }
  }, [key, idKey, kind, title, primaryLogo, year])

  return set
}

