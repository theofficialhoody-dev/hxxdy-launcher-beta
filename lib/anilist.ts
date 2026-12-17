'use client'

import { cleanTitleQuery, normalizeMediaTitle, scoreMediaTitle } from '@/lib/cinemeta'

/**
 * Keyless AniList fallback for anime. Wikidata/Cinemeta often list a licensor rather than the animation
 * studio, and TVMaze does not cover most catalogue films. AniList names the main studios directly, and its
 * banner is a usable wide backdrop when the keyed sources have none.
 *
 * No key is needed for public queries, so this runs on the static export like Cinemeta. Calls coalesce per
 * title and are cached in memory only; the studio mark that results is stored by the normal studio cache.
 */
export type AniListTitle = { name: string; studios: string[]; banner?: string }

const ANILIST_API = 'https://graphql.anilist.co'
const TIMEOUT_MS = 4000
const CACHE_TTL_MS = 10 * 60 * 1000
const MISS_TTL_MS = 2 * 60 * 1000
const CACHE_LIMIT = 200

const QUERY = `query ($search: String) {
  Page(perPage: 5) {
    media(search: $search, type: ANIME, sort: SEARCH_MATCH) {
      title { romaji english native }
      format
      bannerImage
      studios { edges { isMain node { name } } }
    }
  }
}`

type AniListMedia = {
  title?: { romaji?: string; english?: string; native?: string }
  bannerImage?: string | null
  studios?: { edges?: { isMain?: boolean; node?: { name?: string } }[] }
}

type Cached = { expiresAt: number; value: AniListTitle | null }

const cache = new Map<string, Cached>()
const inFlight = new Map<string, Promise<AniListTitle | null>>()

function secure(url: string): string {
  return url.replace(/^http:/, 'https:')
}

async function search(title: string, year?: string): Promise<AniListTitle | null> {
  const cleaned = cleanTitleQuery(title, year)
  if (!cleaned.title) return null
  const key = `${normalizeMediaTitle(cleaned.title)}:${cleaned.year ?? ''}`
  const cached = cache.get(key)
  if (cached && cached.expiresAt > Date.now()) return cached.value
  const active = inFlight.get(key)
  if (active) return active

  const request = (async () => {
    try {
      const response = await fetch(ANILIST_API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: QUERY, variables: { search: cleaned.title } }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (!response.ok) return null
      const body = (await response.json()) as { data?: { Page?: { media?: AniListMedia[] } } }
      const best = (body.data?.Page?.media ?? [])
        .map((media) => ({
          media,
          score: scoreMediaTitle(
            cleaned.title,
            media.title?.english ?? media.title?.romaji ?? media.title?.native ?? '',
            cleaned.year,
          ),
        }))
        .filter((entry) => entry.score >= 0.65)
        .sort((a, b) => b.score - a.score)[0]?.media
      if (!best) return null
      const name = best.title?.english ?? best.title?.romaji ?? best.title?.native ?? ''
      const studios = [
        ...new Set(
          (best.studios?.edges ?? [])
            .filter((edge) => edge.isMain)
            .map((edge) => edge.node?.name?.trim())
            .filter((value): value is string => !!value),
        ),
      ]
      const banner = best.bannerImage ? secure(best.bannerImage) : undefined
      return {
        name,
        studios,
        ...(banner ? { banner } : {}),
      }
    } catch {
      return null
    }
  })().then((value) => {
    cache.set(key, {
      value,
      expiresAt: Date.now() + (value ? CACHE_TTL_MS : MISS_TTL_MS),
    })
    while (cache.size > CACHE_LIMIT) {
      const oldest = cache.keys().next().value
      if (oldest) cache.delete(oldest)
    }
    return value
  }).finally(() => {
    inFlight.delete(key)
  })

  inFlight.set(key, request)
  return request
}

/** Main animation studios and the optional wide banner for a title, or `null` when AniList has no match. */
export async function anilistTitle(title: string, year?: string): Promise<AniListTitle | null> {
  return search(title, year)
}
