// Fuzzy path scoring for Quick Open. Pure; no DOM.

export interface Match {
  path: string
  score: number
  /** Indices of matched characters in `path` (for highlighting). */
  hits: number[]
}

const BASE = 1
const BOUNDARY = 8
const BASENAME = 3
const CONSECUTIVE = 5
const GAP_CAP = 10
const PREFIX_BONUS = 20

function isSep(c: string): boolean {
  return c === '/' || c === '.' || c === '-' || c === '_'
}

function isBoundary(path: string, j: number): boolean {
  if (j === 0) return true
  const prev = path[j - 1]
  if (isSep(prev)) return true
  const c = path[j]
  return c !== c.toLowerCase() && prev === prev.toLowerCase() && prev !== prev.toUpperCase()
}

function normalize(query: string): string {
  return query.replace(/\s+/g, '').toLowerCase()
}

function matchNormalized(q: string, path: string): Match | null {
  const m = q.length
  if (m === 0) return { path, score: 0, hits: [] }
  const lower = path.toLowerCase()
  const n = lower.length
  // Cheap subsequence prefilter.
  let qi = 0
  for (let j = 0; j < n && qi < m; j++) if (lower[j] === q[qi]) qi++
  if (qi < m) return null

  const baseStart = path.lastIndexOf('/') + 1
  const NEG = -Infinity
  // dp[i][j]: best score with q[i] matched at path[j]; prev[i][j]: chosen k for q[i-1].
  const dp: Float64Array[] = []
  const prev: Int32Array[] = []
  for (let i = 0; i < m; i++) {
    const row = new Float64Array(n).fill(NEG)
    const from = new Int32Array(n).fill(-1)
    for (let j = i; j < n; j++) {
      if (lower[j] !== q[i]) continue
      const cs = BASE + (isBoundary(path, j) ? BOUNDARY : 0) + (j >= baseStart ? BASENAME : 0)
      if (i === 0) {
        row[j] = cs
        continue
      }
      let best = NEG
      let bestK = -1
      const p = dp[i - 1]
      for (let k = i - 1; k < j; k++) {
        if (p[k] === NEG) continue
        const v = p[k] + (k === j - 1 ? CONSECUTIVE : -Math.min(j - k - 1, GAP_CAP))
        if (v > best) {
          best = v
          bestK = k
        }
      }
      if (bestK >= 0) {
        row[j] = best + cs
        from[j] = bestK
      }
    }
    dp.push(row)
    prev.push(from)
  }

  let bestJ = -1
  let bestScore = NEG
  const last = dp[m - 1]
  for (let j = m - 1; j < n; j++) {
    if (last[j] > bestScore) {
      bestScore = last[j]
      bestJ = j
    }
  }
  if (bestJ < 0) return null
  const hits = new Array<number>(m)
  for (let i = m - 1, j = bestJ; i >= 0; i--) {
    hits[i] = j
    j = prev[i][j]
  }
  // The query (its last `/` segment, for `ui/state`) is a prefix of the file name.
  const seg = m - 1 - q.lastIndexOf('/')
  if (seg > 0 && hits[m - seg] === baseStart && hits[m - 1] === baseStart + seg - 1) bestScore += PREFIX_BONUS
  return { path, score: bestScore, hits }
}

export function fuzzyMatch(query: string, path: string): Match | null {
  return matchNormalized(normalize(query), path)
}

const baseLen = (p: string): number => p.length - p.lastIndexOf('/') - 1

export function rankFiles(query: string, files: string[], limit = 50): Match[] {
  const q = normalize(query)
  if (q === '') return files.slice(0, limit).map((path) => ({ path, score: 0, hits: [] }))
  const out: Match[] = []
  for (const f of files) {
    const m = matchNormalized(q, f)
    if (m) out.push(m)
  }
  out.sort(
    (a, b) =>
      b.score - a.score ||
      // Tighter file name first (store.ts before store.test.ts), then shallower path.
      baseLen(a.path) - baseLen(b.path) ||
      a.path.length - b.path.length ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  )
  return out.slice(0, limit)
}
