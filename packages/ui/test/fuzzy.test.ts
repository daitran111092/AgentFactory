import { describe, expect, it } from 'vitest'
import { fuzzyMatch, rankFiles } from '../src/files/fuzzy'

describe('fuzzyMatch', () => {
  it('matches a subsequence and reports hit positions', () => {
    expect(fuzzyMatch('pj', 'package.json')?.hits).toEqual([0, 8])
  })
  it('returns null when not a subsequence', () => {
    expect(fuzzyMatch('xyz', 'package.json')).toBeNull()
  })
  it('is case-insensitive and ignores whitespace in the query', () => {
    expect(fuzzyMatch('PKG', 'package.json')).not.toBeNull()
    expect(fuzzyMatch('p j', 'package.json')?.hits).toEqual([0, 8])
  })
  it('empty query matches with score 0', () => {
    expect(fuzzyMatch('', 'a.ts')).toEqual({ path: 'a.ts', score: 0, hits: [] })
  })
})

describe('rankFiles', () => {
  it('prefers basename matches over directory matches', () => {
    const r = rankFiles('package', ['packages/ui/src/a.ts', 'package.json', 'packages/ui/package.json'])
    expect(r[0].path).toBe('package.json')
    const paths = r.map((m) => m.path)
    expect(paths.indexOf('packages/ui/package.json')).toBeLessThan(paths.indexOf('packages/ui/src/a.ts'))
  })
  it('favours camelCase word starts in the basename', () => {
    expect(rankFiles('fv', ['src/fav/index.ts', 'src/files/FileViewer.tsx'])[0].path).toBe('src/files/FileViewer.tsx')
  })
  it('favours segment boundaries', () => {
    expect(
      rankFiles('setlocal', ['docs/settings-local-guide.md', '.claude/settings.local.json'])[0].path,
    ).toBe('.claude/settings.local.json')
    // Same, with the better match under a much longer directory: the tighter file name wins, not the path length.
    expect(
      rankFiles('setlocal', ['docs/settings-local-guide.md', 'some/deep/project/.claude/settings.local.json'])[0].path,
    ).toBe('some/deep/project/.claude/settings.local.json')
  })
  it('an exact name beats a longer name with the same prefix, even under a longer path', () => {
    expect(rankFiles('store', ['t/store.test.ts', 'src/state/store.ts']).map((m) => m.path)).toEqual([
      'src/state/store.ts',
      't/store.test.ts',
    ])
    expect(rankFiles('app', ['app.test.tsx', 'src/components/App.tsx'])[0].path).toBe('src/components/App.tsx')
  })
  it('a query with / gets the name-prefix bonus for its last segment', () => {
    const r = rankFiles('ui/state', [
      'packages/ui/test/mcpStatus.test.tsx',
      'packages/ui/src/files/state.ts',
      'packages/ui/src/state/nav.ts',
    ])
    expect(r[0].path).toBe('packages/ui/src/files/state.ts')
  })
  it('matches queries containing / through directories', () => {
    const r = rankFiles('ui/state', ['packages/daemon/src/a.ts', 'packages/ui/src/files/state.ts'])
    expect(r[0].path).toBe('packages/ui/src/files/state.ts')
  })
  it('empty query returns first `limit` paths in input order', () => {
    expect(rankFiles('', ['c', 'a', 'b', 'd'], 3).map((m) => m.path)).toEqual(['c', 'a', 'b'])
  })
  it('respects the limit', () => {
    expect(rankFiles('a', ['a1', 'a2', 'a3'], 2)).toHaveLength(2)
  })
  it('is fast on 50k paths', () => {
    let seed = 12345
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296)
    const alphabet = 'abcdefghijklmnopqrstuvwxyz-_./'
    const paths: string[] = []
    for (let i = 0; i < 50_000; i++) {
      let s = ''
      for (let j = 0; j < 40; j++) s += alphabet[Math.floor(rnd() * alphabet.length)]
      paths.push(s)
    }
    paths.push('src/files/FileViewer.tsx')
    rankFiles('fileview', paths) // warm-up
    const t0 = performance.now()
    const r = rankFiles('fileview', paths)
    const dt = performance.now() - t0
    expect(r.some((m) => m.path === 'src/files/FileViewer.tsx')).toBe(true)
    expect(dt).toBeLessThan(process.env.CI ? 450 : 150)
  })
})
