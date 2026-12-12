import {describe, expect, it} from 'vitest'
import {
  addBookmark,
  addKeyword,
  addRule,
  addVisits,
  clearHistory,
  createBookmark,
  createKeywordRule,
  createRule,
  emptyVaultData,
  generateTrayKey,
  HISTORY_MAX_AGE_MS,
  isCoreError,
  isProtected,
  mergeTrayRecords,
  migrateVaultData,
  recordOpen,
  removeBookmark,
  removeHistoryItem,
  removeKeyword,
  removeKeywordImpact,
  removeRule,
  removeRuleImpact,
  replaceBookmark,
  ruleKey,
  setBookmarkIcons,
  setKeywordPaused,
  setPausedFor,
  setRulePaused,
  updateSettings,
  type VaultData
} from '../src/index.ts'

const NOW = 1_700_000_000_000
const ICON = 'data:image/png;base64,iVBORw0KGgo='

/** A v4 entry as older builds stored it. */
function legacy(id: string, url: string, extra: Record<string, unknown> = {}) {
  return {id, url, title: '', matchMode: 'site', extraHosts: [], createdAt: NOW, openCount: 0, ...extra}
}

function vault(): VaultData {
  let data = emptyVaultData()
  data = addRule(data, createRule('example.com', 'site', NOW))
  data = addRule(data, createRule('example.org/a', 'exact', NOW))
  data = addBookmark(data, createBookmark({url: 'https://example.com/novel/1', title: 'Novel'}, NOW, 'b1'))
  data = addBookmark(data, createBookmark({url: 'https://blog.example.com/', title: 'Blog'}, NOW, 'b2'))
  data = addBookmark(data, createBookmark({url: 'https://example.org/a', title: 'A'}, NOW, 'b3'))
  return addVisits(data, [
    {url: 'https://example.com/novel/2', title: 'Chapter 2', at: NOW},
    {url: 'https://example.org/a', title: 'A', at: NOW}
  ], NOW)
}

describe('vault operations', () => {
  it('bookmarks: add / replace / record / icons / remove', () => {
    let data = vault()
    expect(data.bookmarks.map((b) => b.id)).toEqual(['b3', 'b2', 'b1'])
    data = replaceBookmark(data, {...data.bookmarks[0]!, title: 'Renamed'})
    expect(data.bookmarks[0]?.title).toBe('Renamed')
    data = recordOpen(data, 'b1', NOW + 5)
    expect(data.bookmarks.find((b) => b.id === 'b1')).toMatchObject({openCount: 1, lastOpenedAt: NOW + 5})
    data = setBookmarkIcons(data, new Map([['b1', ICON], ['b2', 'https://evil.test/x.png'], ['nope', ICON]]))
    expect(data.bookmarks.find((b) => b.id === 'b1')?.icon).toBe(ICON)
    expect(data.bookmarks.find((b) => b.id === 'b2')).not.toHaveProperty('icon')
    data = removeBookmark(data, 'b2')
    expect(data.bookmarks.map((b) => b.id)).toEqual(['b3', 'b1'])
    // A bookmark going doesn't touch the rules.
    expect(data.rules).toHaveLength(2)
  })

  it('a rule going takes the bookmarks and history only it covered', () => {
    let data = addRule(vault(), createRule('blog.example.com', 'site', NOW))
    // The subdomain rule is redundant while example.com is active.
    expect(data.rules.map(ruleKey)).toEqual(['exact:example.org/a', 'site:example.com'])
    data = setRulePaused(data, 'site:example.com', true)
    data = addRule(data, createRule('blog.example.com', 'site', NOW))
    const impact = removeRuleImpact(data, 'site:example.com')
    // blog.example.com is still covered by its own rule.
    expect(impact.bookmarks.map((b) => b.id)).toEqual(['b1'])
    expect(impact.history.map((h) => h.url)).toEqual(['https://example.com/novel/2'])
    data = removeRule(data, 'site:example.com')
    expect(data.bookmarks.map((b) => b.id)).toEqual(['b3', 'b2'])
    expect(data.history.map((h) => h.url)).toEqual(['https://example.org/a'])
    expect(data.rules.map(ruleKey)).toEqual(['site:blog.example.com', 'exact:example.org/a'])
    expect(removeRuleImpact(data, 'site:nothing.test')).toEqual({bookmarks: [], history: []})
  })

  it('pausing from a bookmark pauses every rule covering it, and resuming resumes them', () => {
    let data = emptyVaultData()
    data = addRule(data, createRule('example.com', 'site', NOW))
    data = setRulePaused(data, 'site:example.com', true)
    data = addRule(data, createRule('example.com/page', 'exact', NOW))
    data = setRulePaused(data, 'site:example.com', false)
    // Resuming the site made the exact rule redundant.
    expect(data.rules.map(ruleKey)).toEqual(['site:example.com'])
    data = addRule(data, createRule('cdn.example.net', 'site', NOW))
    data = setPausedFor(data, 'https://www.example.com/x', true)
    expect(isProtected(data, 'https://example.com/')).toBe(false)
    expect(isProtected(data, 'https://cdn.example.net/')).toBe(true)
    data = setPausedFor(data, 'https://example.com/y', false)
    expect(isProtected(data, 'https://example.com/')).toBe(true)
  })

  it('history: visits merge per address, prune with age, and can be removed or cleared', () => {
    let data = vault()
    data = addVisits(data, [{url: 'https://example.com/novel/3', title: 'Chapter 3', at: NOW + 10}], NOW + 10)
    expect(data.history.map((h) => h.title)).toEqual(['Chapter 3', 'Chapter 2', 'A'])
    data = addVisits(data, [], NOW + HISTORY_MAX_AGE_MS + 5)
    expect(data.history.map((h) => h.title)).toEqual(['Chapter 3'])
    data = removeHistoryItem(addVisits(data, [{url: 'https://example.org/a', title: 'A', at: NOW + 20}], NOW + 20), 'https://example.org/a#frag')
    expect(data.history.map((h) => h.title)).toEqual(['Chapter 3'])
    expect(clearHistory(data).history).toEqual([])
  })
})

describe('mergeTrayRecords', () => {
  const a = {id: 'a', visit: {url: 'https://example.com/a', title: 'A', at: NOW + 1}}
  const b = {id: 'b', visit: {url: 'https://example.com/b', title: 'B', at: NOW + 2}}
  const protecting = () => addRule(emptyVaultData(), createRule('example.com', 'site', NOW))

  it('merges new records and remembers every record in the tray as merged', () => {
    const data = mergeTrayRecords(protecting(), [a], NOW + 5)!
    expect(data.history.map((h) => h.title)).toEqual(['A'])
    expect(data.trayMerged).toEqual(['a'])
  })

  it('leaves out records no rule covers any more (the rule was deleted after they were sealed)', () => {
    const other = {id: 'c', visit: {url: 'https://other.example.net/', title: 'C', at: NOW + 3}}
    const data = mergeTrayRecords(protecting(), [a, other], NOW + 5)!
    expect(data.history.map((h) => h.title)).toEqual(['A'])
    expect(mergeTrayRecords(emptyVaultData(), [a], NOW + 5)).toBeNull()
    // A paused rule still covers its records.
    const paused = setRulePaused(protecting(), 'site:example.com', true)
    expect(mergeTrayRecords(paused, [a], NOW + 5)!.history).toHaveLength(1)
  })

  it("does not merge again what the last unlock merged when the tray wasn't emptied", () => {
    let data = mergeTrayRecords(protecting(), [a], NOW + 5)!
    // Deleted by the user meanwhile: must not come back.
    data = removeHistoryItem(data, a.visit.url)
    expect(mergeTrayRecords(data, [a], NOW + 6)).toBeNull()
    data = mergeTrayRecords(data, [a, b], NOW + 6)!
    expect(data.history.map((h) => h.title)).toEqual(['B'])
    expect(data.trayMerged).toEqual(['a', 'b'])
  })

  it('merges records whose title a keyword rule matches, whatever their address', () => {
    const titled = {id: 't', visit: {url: 'https://other.example.net/p', title: 'Weekly ＳＥＣＲＥＴ notes', at: NOW + 3}}
    const untitled = {id: 'u', visit: {url: 'https://other.example.net/q', title: 'Weekly notes', at: NOW + 4}}
    const data = addKeyword(emptyVaultData(), createKeywordRule('Secret', NOW))
    const merged = mergeTrayRecords(data, [titled, untitled], NOW + 5)!
    expect(merged.history.map((h) => h.url)).toEqual(['https://other.example.net/p'])
    expect(merged.trayMerged).toEqual(['t', 'u'])
    // A paused keyword still covers its records.
    expect(mergeTrayRecords(setKeywordPaused(data, 'secret', true), [titled], NOW + 5)!.history).toHaveLength(1)
  })

  it('forgets the ids once the tray is empty, and changes nothing when there is nothing', () => {
    const data = mergeTrayRecords(protecting(), [a], NOW + 5)!
    expect(mergeTrayRecords(data, [], NOW + 6)).not.toHaveProperty('trayMerged')
    expect(mergeTrayRecords(emptyVaultData(), [], NOW)).toBeNull()
  })
})

describe('keyword rules in the vault', () => {
  it('deleting a keyword takes the history only it covered', () => {
    let data = addRule(emptyVaultData(), createRule('example.com', 'site', NOW))
    data = addKeyword(data, createKeywordRule('diary', NOW))
    data = addKeyword(data, createKeywordRule('notes', NOW))
    data = addVisits(
      data,
      [
        {url: 'https://a.test/1', title: 'My diary', at: NOW},
        {url: 'https://a.test/2', title: 'Diary notes', at: NOW + 1},
        {url: 'https://example.com/3', title: 'Diary at example', at: NOW + 2},
        {url: 'https://b.test/4', title: 'Unrelated', at: NOW + 3}
      ],
      NOW + 5
    )
    expect(removeKeywordImpact(data, 'diary').history.map((h) => h.url)).toEqual(['https://a.test/1'])
    const after = removeKeyword(data, 'diary')
    expect(after.keywords.map((k) => k.keyword)).toEqual(['notes'])
    expect(after.history.map((h) => h.url)).toEqual(['https://b.test/4', 'https://example.com/3', 'https://a.test/2'])
    expect(removeKeywordImpact(data, 'missing')).toEqual({history: []})
  })

  it('deleting a URL rule keeps history a keyword still matches', () => {
    let data = addRule(emptyVaultData(), createRule('example.com', 'site', NOW))
    data = addKeyword(data, createKeywordRule('diary', NOW))
    data = addVisits(
      data,
      [
        {url: 'https://example.com/1', title: 'My diary', at: NOW},
        {url: 'https://example.com/2', title: 'Other', at: NOW + 1}
      ],
      NOW + 5
    )
    expect(removeRuleImpact(data, 'site:example.com').history.map((h) => h.url)).toEqual(['https://example.com/2'])
  })

  it('pausing and resuming a keyword', () => {
    const data = addKeyword(emptyVaultData(), createKeywordRule('diary', NOW))
    const paused = setKeywordPaused(data, 'diary', true)
    expect(paused.keywords).toEqual([{keyword: 'diary', createdAt: NOW, paused: true}])
    expect(setKeywordPaused(paused, 'diary', false).keywords).toEqual([{keyword: 'diary', createdAt: NOW}])
  })
})

describe('migrateVaultData', () => {
  it('round-trips a v6 payload and drops unknown settings', async () => {
    const base = addKeyword(addKeyword(vault(), createKeywordRule('Diary', NOW)), {...createKeywordRule('ノート', NOW), paused: true})
    const data = {...updateSettings(base, {skipSaveNotice: true}), trayKey: await generateTrayKey(), trayMerged: ['aaaa', 'bbbb']}
    data.rules = data.rules.map((r) => (r.mode === 'exact' ? {...r, paused: true} : r))
    expect(migrateVaultData(JSON.parse(JSON.stringify(data)))).toEqual(data)
    expect(migrateVaultData({...emptyVaultData(), settings: {extra: 1}}).settings).toEqual({})
    expect(migrateVaultData({version: 1, entries: []}).settings).toEqual({})
  })

  it('drops a malformed tray key, icon or pause instead of failing', () => {
    const data = vault()
    const raw = JSON.parse(JSON.stringify(data))
    raw.trayKey = {x: 'AA', y: 'AA', d: 'AA'}
    raw.trayMerged = ['ok', 3]
    raw.bookmarks[0].icon = 'https://example.com/favicon.ico'
    raw.rules[0].paused = 'yes'
    const out = migrateVaultData(raw)
    expect(out).not.toHaveProperty('trayKey')
    expect(out).not.toHaveProperty('trayMerged')
    expect(out.bookmarks[0]).not.toHaveProperty('icon')
    expect(out.rules[0]).not.toHaveProperty('paused')
  })

  it('upgrades a v5 payload: no keywords yet', () => {
    const v5 = JSON.parse(JSON.stringify(vault()))
    v5.version = 5
    delete v5.keywords
    const out = migrateVaultData(v5)
    expect(out.version).toBe(6)
    expect(out.keywords).toEqual([])
    expect(out.rules).toEqual(vault().rules)
  })

  it('normalizes stored keywords and drops a malformed pause', () => {
    const raw = JSON.parse(JSON.stringify(emptyVaultData()))
    raw.keywords = [
      {keyword: 'ＤＩＡＲＹ', createdAt: 2, paused: 'yes'},
      {keyword: 'diary', createdAt: 1}
    ]
    expect(migrateVaultData(raw).keywords).toEqual([{keyword: 'diary', createdAt: 1}])
  })

  it('drops the retired open-mode setting from older payloads', () => {
    for (const openMode of ['current', 'newTab', 'incognito', 'teleport']) {
      for (const version of [1, 4]) {
        const out = migrateVaultData({version, entries: [], settings: {openMode, skipSaveNotice: true}})
        expect(out.settings).toEqual({skipSaveNotice: true})
      }
    }
  })

  it('splits each v4 entry into a bookmark and a rule, extra hosts into rules of their own', () => {
    const out = migrateVaultData({
      version: 4,
      entries: [
        legacy('a', 'https://example.com/novel', {title: 'Novel', extraHosts: ['cdn.example.net'], icon: ICON, lastOpenedAt: NOW + 1, openCount: 3}),
        legacy('b', 'https://example.org/page?q=1', {matchMode: 'exact', title: 'Page'})
      ]
    })
    expect(out.version).toBe(6)
    expect(out.keywords).toEqual([])
    expect(out.bookmarks).toEqual([
      {id: 'a', url: 'https://example.com/novel', title: 'Novel', createdAt: NOW, openCount: 3, lastOpenedAt: NOW + 1, icon: ICON},
      {id: 'b', url: 'https://example.org/page?q=1', title: 'Page', createdAt: NOW, openCount: 0}
    ])
    expect(out.rules).toEqual([
      {mode: 'site', host: 'example.com', createdAt: NOW},
      {mode: 'site', host: 'cdn.example.net', createdAt: NOW},
      {mode: 'exact', url: 'https://example.org/page?q=1', createdAt: NOW}
    ])
    expect(out.history).toEqual([])
    expect(out).not.toHaveProperty('trayKey')
  })

  it('merges duplicates without narrowing what is protected; paused only when every source was', () => {
    const out = migrateVaultData({
      version: 4,
      entries: [
        // The same address saved as a site entry and as an exact entry.
        legacy('a', 'https://example.com/', {title: 'Old', openCount: 5, createdAt: NOW - 10}),
        legacy('b', 'https://www.example.com', {matchMode: 'exact', title: 'New', lastOpenedAt: NOW + 9, icon: ICON}),
        // A paused entry whose extra host an active entry shares.
        legacy('c', 'https://example.net/', {paused: true, extraHosts: ['cdn.test']}),
        legacy('d', 'https://example.info/', {extraHosts: ['cdn.test', 'video.cdn.test']}),
        // Paused everywhere: stays paused.
        legacy('e', 'https://example.edu/', {paused: true}),
        legacy('f', 'https://example.edu/x', {paused: true})
      ]
    })
    expect(out.bookmarks.map((b) => b.id)).toEqual(['a', 'c', 'd', 'e', 'f'])
    expect(out.bookmarks[0]).toEqual({
      id: 'a',
      url: 'https://www.example.com',
      title: 'New',
      createdAt: NOW - 10,
      openCount: 5,
      lastOpenedAt: NOW + 9,
      icon: ICON
    })
    expect(out.rules).toEqual([
      {mode: 'site', host: 'example.com', createdAt: NOW - 10},
      {mode: 'site', host: 'example.net', createdAt: NOW, paused: true},
      {mode: 'site', host: 'cdn.test', createdAt: NOW},
      {mode: 'site', host: 'example.info', createdAt: NOW},
      {mode: 'site', host: 'example.edu', createdAt: NOW, paused: true}
    ])
    // Migrating the result again changes nothing.
    expect(migrateVaultData(JSON.parse(JSON.stringify(out)))).toEqual(out)
  })

  it('keeps an extra host as stored instead of normalizing it again (which would widen it)', () => {
    // `www.example.com` is what `www.www.example.com` normalizes to: a rule for it must not become `example.com`.
    const out = migrateVaultData({version: 4, entries: [legacy('a', 'https://example.net/', {extraHosts: ['www.example.com', 'WWW.Example.org']})]})
    expect(out.rules.map((r) => (r.mode === 'site' ? r.host : r.url))).toEqual(['example.net', 'www.example.com', 'example.org'])
  })

  it('keeps an active exact rule under a paused site rule', () => {
    const out = migrateVaultData({
      version: 4,
      entries: [legacy('a', 'https://example.com/', {paused: true}), legacy('b', 'https://example.com/x', {matchMode: 'exact'})]
    })
    expect(out.rules.map(ruleKey)).toEqual(['site:example.com', 'exact:example.com/x'])
    expect(isProtected(out, 'https://example.com/x')).toBe(true)
    expect(isProtected(out, 'https://example.com/y')).toBe(false)
  })

  it('makes no rule for an entry without an http(s) host, so the result opens again', () => {
    const out = migrateVaultData({
      version: 4,
      entries: [legacy('a', 'ftp://example.com/x', {matchMode: 'exact'}), legacy('b', 'file:///notes.txt')]
    })
    expect(out.rules).toEqual([])
    expect(out.bookmarks.map((b) => b.id)).toEqual(['a', 'b'])
    expect(migrateVaultData(JSON.parse(JSON.stringify(out)))).toEqual(out)
  })

  it('keeps a stored site host that is already normalized, even with a leading www.', () => {
    const data = addRule(emptyVaultData(), createRule('www.www.example.com', 'site', NOW))
    expect(data.rules).toEqual([{mode: 'site', host: 'www.example.com', createdAt: NOW}])
    expect(migrateVaultData(JSON.parse(JSON.stringify(data))).rules).toEqual(data.rules)
    // One stored before normalizing still gets normalized.
    const raw = {...emptyVaultData(), rules: [{mode: 'site', host: 'Example.COM.', createdAt: NOW}]}
    expect(migrateVaultData(raw).rules).toEqual([{mode: 'site', host: 'example.com', createdAt: NOW}])
  })

  it('upgrades v1–v3 entries (note and tags dropped, icons only from v4)', () => {
    const v1 = {id: 'x', url: 'https://example.com/', title: 'T', matchMode: 'site', createdAt: NOW, openCount: 0, note: 'n', tags: ['t']}
    for (const raw of [
      {version: 1, entries: [v1]},
      {version: 2, entries: [{...v1, extraHosts: []}]},
      {version: 3, entries: [{...legacy('x', 'https://example.com/'), title: 'T', icon: ICON}]}
    ]) {
      const out = migrateVaultData(raw)
      expect(out.bookmarks).toEqual([{id: 'x', url: 'https://example.com/', title: 'T', createdAt: NOW, openCount: 0}])
      expect(out.rules).toEqual([{mode: 'site', host: 'example.com', createdAt: NOW}])
    }
    expect(() => migrateVaultData({version: 1, entries: [{...v1, tags: undefined}]})).toThrow()
    expect(() => migrateVaultData({version: 2, entries: [v1]})).toThrow()
    expect(() => migrateVaultData({version: 4, entries: [{...legacy('x', 'https://example.com/'), icon: 1}]})).toThrow()
  })

  it('keeps each optional setting only when it is a boolean', () => {
    for (const key of ['skipSaveNotice', 'skipSaveCheck', 'skipCoverNotice'] as const) {
      const data = updateSettings(emptyVaultData(), {[key]: true})
      expect(migrateVaultData(JSON.parse(JSON.stringify(data))).settings).toEqual({[key]: true})
      expect(migrateVaultData({...emptyVaultData(), settings: {[key]: 'yes'}}).settings).toEqual({})
      expect(emptyVaultData().settings).not.toHaveProperty(key)
    }
  })

  it('rejects malformed payloads and unknown versions', () => {
    const cases: [unknown, string][] = [
      [null, 'invalid-data'],
      [{version: 1, entries: [{id: 1}]}, 'invalid-data'],
      [{version: 1, entries: 'x'}, 'invalid-data'],
      [{...emptyVaultData(), rules: [{mode: 'site', host: '', createdAt: 1}]}, 'invalid-data'],
      [{...emptyVaultData(), rules: [{mode: 'exact', url: 'ftp://x.test/', createdAt: 1}]}, 'invalid-data'],
      [{...emptyVaultData(), bookmarks: [{id: 'x'}]}, 'invalid-data'],
      [{...emptyVaultData(), history: [{url: 'https://x.test/', title: '', lastVisitedAt: 'now', visitCount: 1}]}, 'invalid-data'],
      [{...emptyVaultData(), history: undefined}, 'invalid-data'],
      [{...emptyVaultData(), keywords: undefined}, 'invalid-data'],
      [{...emptyVaultData(), keywords: [{keyword: 'x', createdAt: 1}]}, 'invalid-data'],
      [{...emptyVaultData(), keywords: [{keyword: 3, createdAt: 1}]}, 'invalid-data'],
      [{version: 99, entries: []}, 'unsupported-version']
    ]
    for (const [raw, code] of cases) {
      try {
        migrateVaultData(raw)
        expect.unreachable()
      } catch (error) {
        expect(isCoreError(error, code as never), JSON.stringify(raw)).toBe(true)
      }
    }
  })
})
