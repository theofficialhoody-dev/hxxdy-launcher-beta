export type CinemetaKind = 'movie' | 'series'

export type CinemetaMatch = {
  id: string | null
  logo: string | null
  name: string
  type: CinemetaKind
}

type CinemetaMeta = {
  id?: string
  imdb_id?: string
  name?: string
  logo?: string
  year?: string
  releaseInfo?: string
}
type ScoredMatch = { match: CinemetaMatch; score: number }

const CINEMETA_SEARCH = 'https://v3-cinemeta.strem.io/catalog'
const CACHE_TTL_MS = 10 * 60 * 1000
const MISS_TTL_MS = 2 * 60 * 1000
const TIMEOUT_MS = 9000

type CachedMatch = { expiresAt: number; value: CinemetaMatch | null }

const cache = new Map<string, CachedMatch>()
const inFlight = new Map<string, Promise<CinemetaMatch | null>>()
const metaCache = new Map<string, { expiresAt: number; metas: CinemetaMeta[] | null }>()
const metaInFlight = new Map<string, Promise<CinemetaMeta[] | null>>()

export function cleanTitleQuery(value: string, preferredYear?: string): { title: string; year?: string } {
  const year = preferredYear?.match(/\b(?:19|20)\d{2}\b/)?.[0] ?? value.match(/\b(?:19|20)\d{2}\b/)?.[0]
  const title = value
    .replace(/\s*(?:[-–—:|·]\s*)?(?:s\d+\s*(?:[:·-]\s*e\d+)?|season\s+\d+|episode\s+\d+)\b.*$/i, '')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return { title, year }
}

export function normalizeMediaTitle(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function mediaYear(meta: CinemetaMeta): string | undefined {
  return (meta.releaseInfo ?? meta.year ?? '').match(/\b(?:19|20)\d{2}\b/)?.[0]
}

export function scoreMediaTitle(wanted: string, candidate: string, year?: string, candidateYear?: string): number {
  const left = normalizeMediaTitle(wanted)
  const right = normalizeMediaTitle(candidate)
  if (!left || !right) return 0

  let score = 0
  if (left === right) score = 1
  else if (left.startsWith(right) || right.startsWith(left)) score = 0.78
  else {
    const leftWords = new Set(left.split(' '))
    const rightWords = new Set(right.split(' '))
    const common = [...leftWords].filter((word) => rightWords.has(word)).length
    score = common / Math.max(leftWords.size, rightWords.size)
  }

  if (year && candidateYear) score += year === candidateYear ? 0.2 : -0.2
  return score
}

async function searchMetas(title: string, type: CinemetaKind): Promise<CinemetaMeta[] | null> {
  const key = `${type}:${normalizeMediaTitle(title)}`
  const cached = metaCache.get(key)
  if (cached && cached.expiresAt > Date.now()) return cached.metas
  const active = metaInFlight.get(key)
  if (active) return active

  const request = (async () => {
    let metas: CinemetaMeta[] | null = null
    try {
      const response = await fetch(`${CINEMETA_SEARCH}/${type}/top/search=${encodeURIComponent(title)}.json`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (response.ok) {
        const body = (await response.json()) as { metas?: CinemetaMeta[] }
        metas = body.metas ?? []
      }
    } catch {
      metas = null
    }
    metaCache.set(key, {
      expiresAt: Date.now() + (metas?.length ? CACHE_TTL_MS : MISS_TTL_MS),
      metas,
    })
    if (metaCache.size > 500) {
      const oldest = metaCache.keys().next().value
      if (oldest) metaCache.delete(oldest)
    }
    return metas
  })().finally(() => {
    metaInFlight.delete(key)
  })

  metaInFlight.set(key, request)
  return request
}

async function searchType(
  title: string,
  year: string | undefined,
  type: CinemetaKind,
  exactOnly: boolean,
): Promise<ScoredMatch | null> {
  const metas = await searchMetas(title, type)
  if (!metas?.length) return null
  const best = metas
    .map((meta) => ({
        meta,
        score: scoreMediaTitle(title, meta.name ?? '', year, mediaYear(meta)),
    }))
    .filter(
      (entry) =>
        entry.score >= 0.65 &&
        (!exactOnly || normalizeMediaTitle(entry.meta.name ?? '') === normalizeMediaTitle(title)),
    )
    .sort((a, b) => b.score - a.score)[0]
  if (!best) return null
  const id = (best.meta.imdb_id ?? best.meta.id ?? '').match(/^tt\d+$/i)?.[0] ?? null
  return {
    match: {
      id,
      logo: best.meta.logo?.trim() || null,
      name: best.meta.name ?? '',
      type,
    },
    score: best.score,
  }
}

export function findCinemetaMatch(
  title: string,
  order: CinemetaKind[],
  preferredYear?: string,
  searchAll = false,
  exactOnly = false,
): Promise<CinemetaMatch | null> {
  const cleaned = cleanTitleQuery(title, preferredYear)
  const normalized = normalizeMediaTitle(cleaned.title)
  if (!normalized) return Promise.resolve(null)

  const types = [...new Set(order)]
  const key = `${types.join(',')}:${searchAll ? 'all' : 'first'}:${exactOnly ? 'exact' : 'scored'}:${normalized}:${cleaned.year ?? ''}`
  const existing = cache.get(key)
  if (existing && existing.expiresAt > Date.now()) return Promise.resolve(existing.value)

  const active = inFlight.get(key)
  if (active) return active

  const request = (async () => {
    let result: CinemetaMatch | null = null
    if (searchAll) {
      const matches = await Promise.all(types.map((type) => searchType(cleaned.title, cleaned.year, type, exactOnly)))
      result = matches
        .filter((entry): entry is ScoredMatch => !!entry)
        .sort((a, b) => b.score - a.score)[0]?.match ?? null
    } else {
      for (const type of types) {
        const current = await searchType(cleaned.title, cleaned.year, type, exactOnly)
        if (current?.match.id) {
          result = current.match
          break
        }
        if (current && !result) result = current.match
      }
    }
    cache.set(key, {
      expiresAt: Date.now() + (result ? CACHE_TTL_MS : MISS_TTL_MS),
      value: result,
    })
    if (cache.size > 500) {
      const oldest = cache.keys().next().value
      if (oldest) cache.delete(oldest)
    }
    return result
  })().finally(() => {
    inFlight.delete(key)
  })

  inFlight.set(key, request)
  return request
}
