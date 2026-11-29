import {describe, expect, it} from 'vitest'
import {
  activeEntries,
  activeEntriesCoverUrl,
  addEntry,
  createEntry,
  editEntry,
  entryCoversUrl,
  emptyVaultData,
  findDuplicate,
  isCoreError,
  isEntryIcon,
  isUntitled,
  MAX_ENTRY_ICON_LENGTH,
  migrateVaultData,
  parseExtraHosts,
  recordOpen,
  removeEntry,
  overlappingActiveEntries,
  replaceEntry,
  resumeWidensScope,
  scopesOverlap,
  searchEntries,
  setEntryIcons,
  setEntryPaused,
  updateSettings,
  widensScope,
  addBookmark,
  bookmarkFits,
  bookmarksOutOfScope,
  bookmarkTargets,
  importUrls,
  moveEntryUrl,
  type VaultEntry
} from '../src/index.ts'

const NOW = 1_700_000_000_000
const ICON = 'data:image/png;base64,iVBORw0KGgo='

describe('createEntry', () => {
  it('normalizes input and fills defaults', () => {
    const e = createEntry({url: ' example.com/foo '}, NOW, 'id1')
    expect(e).toEqual({
      id: 'id1',
      url: 'https://example.com/foo',
      title: '',
      matchMode: 'site',
      extraHosts: [],
      createdAt: NOW,
      openCount: 0,
      bookmarks: []
    })
  })
  it('normalizes extra hosts and drops the entry\'s own host in site mode', () => {
    const e = createEntry({url: 'example.com', extraHosts: ['Video.TWIMG.com', 'https://pay.example.net/x?y=1', 'www.example.com', '*.cdn.test']}, NOW)
    expect(e.extraHosts).toEqual(['video.twimg.com', 'pay.example.net', 'cdn.test'])
    const exact = createEntry({url: 'example.com/a', matchMode: 'exact', extraHosts: ['example.com']}, NOW)
    expect(exact.extraHosts).toEqual(['example.com'])
  })
  it('throws invalid-host for an extra host that does not parse', () => {
    try {
      createEntry({url: 'example.com', extraHosts: ['ftp://x.test']}, NOW)
      expect.unreachable()
    } catch (error) {
      expect(isCoreError(error, 'invalid-host')).toBe(true)
    }
  })
  it('keeps a given title and exact mode', () => {
    const e = createEntry({url: 'https://example.org/x', title: ' T ', matchMode: 'exact'}, NOW)
    expect(e.title).toBe('T')
    expect(e.matchMode).toBe('exact')
    expect(e.id).toMatch(/^[0-9a-f-]{36}$/)
  })
  it('throws invalid-url', () => {
    expect(() => createEntry({url: 'ftp://x'}, NOW)).toThrow()
    try {
      createEntry({url: ''}, NOW)
    } catch (error) {
      expect(isCoreError(error, 'invalid-url')).toBe(true)
    }
  })
})

describe('isUntitled', () => {
  it('is true for a blank title and for the domain or URL old entries defaulted to', () => {
    expect(isUntitled(createEntry({url: 'example.com', title: '  '}, NOW))).toBe(true)
    expect(isUntitled({url: 'https://www.example.com/', title: 'example.com'})).toBe(true)
    expect(isUntitled({url: 'https://example.com/a?b=1', title: 'https://example.com/a?b=1'})).toBe(true)
  })
  it('is false for a real title, even one that mentions the site', () => {
    expect(isUntitled({url: 'https://example.com/', title: 'Example'})).toBe(false)
    expect(isUntitled({url: 'https://example.com/', title: 'example.com docs'})).toBe(false)
  })
})

describe('parseExtraHosts', () => {
  it('splits on lines, spaces and commas, de-duplicates and reports what does not parse', () => {
    expect(parseExtraHosts('a.test\n\n b.test, c.test，a.test\nhttp://D.test:8080/p\nftp://x.test\nhttp://')).toEqual({
      hosts: ['a.test', 'b.test', 'c.test', 'd.test'],
      invalid: ['ftp://x.test', 'http://']
    })
    expect(parseExtraHosts(['x.test', 'www.y.test'])).toEqual({hosts: ['x.test', 'y.test'], invalid: []})
    expect(parseExtraHosts('   ')).toEqual({hosts: [], invalid: []})
  })
})

describe('editEntry', () => {
  it('keeps identity and usage stats', () => {
    const e = {...createEntry({url: 'example.com'}, NOW, 'id1'), openCount: 3, lastOpenedAt: NOW + 5}
    const edited = editEntry(e, {url: 'example.org', title: 'Org'})
    expect(edited).toMatchObject({id: 'id1', createdAt: NOW, openCount: 3, lastOpenedAt: NOW + 5, url: 'https://example.org/', title: 'Org', matchMode: 'site'})
  })
  it('keeps extra hosts unless the patch replaces them', () => {
    const e = createEntry({url: 'example.com', extraHosts: ['cdn.test']}, NOW)
    expect(editEntry(e, {url: 'example.com'}).extraHosts).toEqual(['cdn.test'])
    expect(editEntry(e, {url: 'example.com', extraHosts: []}).extraHosts).toEqual([])
  })
  it('keeps the icon on the same host and drops it for a new one', () => {
    const e = {...createEntry({url: 'example.com'}, NOW), icon: ICON}
    expect(editEntry(e, {url: 'https://example.com/other', title: 'T'}).icon).toBe(ICON)
    expect(editEntry(e, {url: 'example.com', matchMode: 'exact'}).icon).toBe(ICON)
    expect(editEntry(e, {url: 'example.org'})).not.toHaveProperty('icon')
    expect(editEntry(createEntry({url: 'example.com'}, NOW), {url: 'example.com'})).not.toHaveProperty('icon')
  })
})

describe('pausing entries', () => {
  it('pauses and resumes one entry by id without touching the rest', () => {
    const a = createEntry({url: 'example.com'}, NOW, 'a')
    const b = createEntry({url: 'example.org'}, NOW, 'b')
    const data = addEntry(addEntry(emptyVaultData(), a), b)
    const paused = setEntryPaused(data, 'a', true)
    expect(paused.entries.find((e) => e.id === 'a')?.paused).toBe(true)
    expect(paused.entries.find((e) => e.id === 'b')).not.toHaveProperty('paused')
    expect(data.entries.every((e) => e.paused === undefined)).toBe(true)
    expect(activeEntries(paused.entries).map((e) => e.id)).toEqual(['b'])
    const resumed = setEntryPaused(paused, 'a', false)
    expect(resumed.entries.find((e) => e.id === 'a')).not.toHaveProperty('paused')
  })
  it('an edit keeps the entry paused', () => {
    const e: VaultEntry = {...createEntry({url: 'example.com'}, NOW), paused: true}
    expect(editEntry(e, {url: 'example.org', title: 'T'}).paused).toBe(true)
    expect(editEntry(createEntry({url: 'example.com'}, NOW), {url: 'example.com'})).not.toHaveProperty('paused')
  })
  it('replacing an entry keeps the paused state the vault has', () => {
    const a = createEntry({url: 'example.com'}, NOW, 'a')
    const paused = setEntryPaused(addEntry(emptyVaultData(), a), 'a', true)
    // A form opened before the pause saves an active copy: it stays paused.
    expect(replaceEntry(paused, {...a, title: 'T'}).entries[0]).toMatchObject({title: 'T', paused: true})
    // A form opened before the resume saves a paused copy: it stays active.
    const resumed = setEntryPaused(paused, 'a', false)
    expect(replaceEntry(resumed, {...a, title: 'T', paused: true}).entries[0]).not.toHaveProperty('paused')
  })
  it('scopesOverlap: shared hosts, subdomains either way, and exact URLs', () => {
    const site = (url: string, extraHosts: string[] = []) => ({url, matchMode: 'site' as const, extraHosts})
    const exact = (url: string) => ({url, matchMode: 'exact' as const, extraHosts: []})
    expect(scopesOverlap(site('https://example.com/'), site('https://mail.example.com/'))).toBe(true)
    expect(scopesOverlap(site('https://mail.example.com/'), site('https://example.com/'))).toBe(true)
    expect(scopesOverlap(site('https://example.com/'), site('https://example.org/', ['cdn.example.com']))).toBe(true)
    expect(scopesOverlap(exact('https://example.com/a'), site('https://example.com/'))).toBe(true)
    expect(scopesOverlap(site('https://example.com/'), exact('https://example.com/a'))).toBe(true)
    expect(scopesOverlap(exact('https://example.com/a'), exact('https://example.com/a#x'))).toBe(true)
    expect(scopesOverlap(exact('https://example.com/a'), exact('https://example.com/b'))).toBe(false)
    expect(scopesOverlap(site('https://example.com/'), site('https://example.org/'))).toBe(false)
    expect(scopesOverlap(site('https://a.example.com/'), site('https://b.example.com/'))).toBe(false)
  })
  it('overlappingActiveEntries lists the other active entries that still cover it', () => {
    const whole = createEntry({url: 'example.com'}, NOW, 'whole')
    const page = createEntry({url: 'https://example.com/a', matchMode: 'exact'}, NOW, 'page')
    const other = createEntry({url: 'example.org'}, NOW, 'other')
    const data = [whole, page, other]
    expect(overlappingActiveEntries(data, 'page').map((e) => e.id)).toEqual(['whole'])
    expect(overlappingActiveEntries(data, 'whole').map((e) => e.id)).toEqual(['page'])
    expect(overlappingActiveEntries([whole, {...page, paused: true}, other], 'whole')).toEqual([])
    expect(overlappingActiveEntries(data, 'missing')).toEqual([])
  })
  it('resumeWidensScope: only when no other active entry already covers it all', () => {
    const whole = createEntry({url: 'example.com'}, NOW, 'whole')
    const page = createEntry({url: 'https://example.com/a', matchMode: 'exact'}, NOW, 'page')
    expect(resumeWidensScope([whole, page], 'page')).toBe(false)
    expect(resumeWidensScope([whole, page], 'whole')).toBe(true)
    expect(resumeWidensScope([{...whole, paused: true}, page], 'page')).toBe(true)
    expect(resumeWidensScope([whole, {...page, extraHosts: ['example.org']}], 'page')).toBe(true)
    expect(resumeWidensScope([whole], 'missing')).toBe(false)
  })
  it('activeEntriesCoverUrl skips paused entries', () => {
    const whole = createEntry({url: 'example.com'}, NOW, 'whole')
    expect(activeEntriesCoverUrl([whole], 'https://mail.example.com/x')).toBe(true)
    expect(activeEntriesCoverUrl([{...whole, paused: true}], 'https://example.com/x')).toBe(false)
    expect(activeEntriesCoverUrl([whole], 'https://example.org/')).toBe(false)
  })
  it('round-trips through the payload; any value but true reads as active', () => {
    const current = createEntry({url: 'example.com'}, NOW, 'x')
    const paused: VaultEntry = {...current, paused: true}
    expect(migrateVaultData(JSON.parse(JSON.stringify({version: 4, entries: [paused], settings: {}}))).entries).toEqual([paused])
    for (const value of [false, 'yes', 1, null]) {
      expect(migrateVaultData({version: 4, entries: [{...current, paused: value}]}).entries).toEqual([current])
    }
  })
})

describe('setEntryIcons', () => {
  it('sets valid icons by id and leaves everything else alone', () => {
    const a = createEntry({url: 'example.com'}, NOW, 'a')
    const b = createEntry({url: 'example.org'}, NOW, 'b')
    const data = addEntry(addEntry(emptyVaultData(), a), b)
    const out = setEntryIcons(data, new Map([['a', ICON], ['b', 'https://example.org/favicon.ico'], ['zz', ICON]]))
    expect(out.entries.map((e) => e.icon)).toEqual([undefined, ICON])
    expect(out.entries).toHaveLength(2)
    expect(data.entries.every((e) => e.icon === undefined)).toBe(true)
  })
})

describe('isEntryIcon', () => {
  it('accepts only bounded base64 image data URLs', () => {
    expect(isEntryIcon(ICON)).toBe(true)
    expect(isEntryIcon('data:image/webp;base64,AAAA')).toBe(true)
    expect(isEntryIcon('data:image/jpeg;base64,AAAA')).toBe(true)
    for (const bad of [
      undefined,
      42,
      '',
      'https://example.com/favicon.ico',
      'data:image/svg+xml;base64,PHN2Zz4=',
      'data:image/png,raw',
      'data:image/png;base64,AA AA',
      'data:text/html;base64,PGI+',
      `data:image/png;base64,${'A'.repeat(MAX_ENTRY_ICON_LENGTH)}`
    ]) {
      expect(isEntryIcon(bad), String(bad).slice(0, 40)).toBe(false)
    }
  })
})

describe('vault operations', () => {
  it('add / replace / record / remove', () => {
    let data = emptyVaultData()
    const a = createEntry({url: 'example.com'}, NOW, 'a')
    const b = createEntry({url: 'example.org'}, NOW, 'b')
    data = addEntry(addEntry(data, a), b)
    expect(data.entries.map((e) => e.id)).toEqual(['b', 'a'])
    data = recordOpen(data, 'a', NOW + 1)
    expect(data.entries[1]).toMatchObject({openCount: 1, lastOpenedAt: NOW + 1})
    data = replaceEntry(data, {...b, title: 'B'})
    expect(data.entries[0]?.title).toBe('B')
    data = removeEntry(data, 'b')
    expect(data.entries.map((e) => e.id)).toEqual(['a'])
    data = updateSettings(data, {skipSaveNotice: true})
    expect(data.settings.skipSaveNotice).toBe(true)
  })
  it('findDuplicate uses normalized identity per match mode', () => {
    const entries = [
      createEntry({url: 'https://www.example.com/a'}, NOW, 'site'),
      createEntry({url: 'https://example.org/p?q=1#x', matchMode: 'exact'}, NOW, 'exact')
    ]
    expect(findDuplicate(entries, {url: 'http://EXAMPLE.com/other', matchMode: 'site'})?.id).toBe('site')
    expect(findDuplicate(entries, {url: 'https://example.com/a', matchMode: 'exact'})).toBeUndefined()
    expect(findDuplicate(entries, {url: 'https://example.org/p?q=1', matchMode: 'exact'})?.id).toBe('exact')
    expect(findDuplicate(entries, {url: 'https://example.org/p/?q=1', matchMode: 'exact'})?.id).toBe('exact')
    expect(findDuplicate(entries, {url: 'https://example.com/', matchMode: 'site'}, 'site')).toBeUndefined()
  })
  it('searchEntries matches title and url; all terms must match', () => {
    const entries = [
      createEntry({url: 'example.com', title: 'Alpha work'}, NOW, '1'),
      createEntry({url: 'example.org', title: 'Beta reading'}, NOW, '2')
    ]
    expect(searchEntries(entries, '').map((e) => e.id)).toEqual(['1', '2'])
    expect(searchEntries(entries, 'ALPHA').map((e) => e.id)).toEqual(['1'])
    expect(searchEntries(entries, 'org').map((e) => e.id)).toEqual(['2'])
    expect(searchEntries(entries, 'reading beta').map((e) => e.id)).toEqual(['2'])
    expect(searchEntries(entries, 'work beta')).toEqual([])
  })
  it('searchEntries also matches extra hosts', () => {
    const entries = [createEntry({url: 'example.com', extraHosts: ['video.cdn.test']}, NOW, '1')]
    expect(searchEntries(entries, 'cdn').map((e) => e.id)).toEqual(['1'])
  })
})

describe('widensScope', () => {
  it('is true for a new entry, a new site / URL / mode, or an added extra host', () => {
    const e = createEntry({url: 'example.com', extraHosts: ['cdn.test']}, NOW, 'x')
    expect(widensScope(undefined, e)).toBe(true)
    expect(widensScope(e, editEntry(e, {url: 'example.org'}))).toBe(true)
    expect(widensScope(e, editEntry(e, {url: 'example.org/a', matchMode: 'exact'}))).toBe(true)
    expect(widensScope(e, editEntry(e, {url: 'example.com', extraHosts: ['cdn.test', 'pay.test']}))).toBe(true)
  })
  it('is true when an exact URL becomes a site, another URL, or a parent site', () => {
    const exact = createEntry({url: 'example.com/a', matchMode: 'exact'}, NOW, 'x')
    expect(widensScope(exact, editEntry(exact, {url: 'example.com/a', matchMode: 'site'}))).toBe(true)
    expect(widensScope(exact, editEntry(exact, {url: 'example.com/b'}))).toBe(true)
    const sub = createEntry({url: 'mail.example.com'}, NOW, 'y')
    expect(widensScope(sub, editEntry(sub, {url: 'example.com'}))).toBe(true)
  })
  it('is false when only the title changes or extra hosts are removed', () => {
    const e = createEntry({url: 'example.com', extraHosts: ['cdn.test']}, NOW, 'x')
    expect(widensScope(e, editEntry(e, {url: 'https://www.example.com/other', title: 'New'}))).toBe(false)
    expect(widensScope(e, editEntry(e, {url: 'example.com', extraHosts: []}))).toBe(false)
  })
  it('is false when the scope narrows to pages already protected', () => {
    const e = createEntry({url: 'example.com', extraHosts: ['cdn.test']}, NOW, 'x')
    expect(widensScope(e, editEntry(e, {url: 'example.com/a', matchMode: 'exact'}))).toBe(false)
    expect(widensScope(e, editEntry(e, {url: 'cdn.test/page', matchMode: 'exact', extraHosts: []}))).toBe(false)
    expect(widensScope(e, editEntry(e, {url: 'mail.example.com', extraHosts: ['img.cdn.test']}))).toBe(false)
    const exact = createEntry({url: 'https://example.com/a', matchMode: 'exact'}, NOW, 'y')
    expect(widensScope(exact, editEntry(exact, {url: 'https://example.com/a', title: 'New'}))).toBe(false)
  })
})

describe('entryCoversUrl', () => {
  it('site entries cover the host and subdomains on label boundaries', () => {
    const site = createEntry({url: 'www.example.com'}, NOW)
    expect(entryCoversUrl(site, 'https://a.example.com/x')).toBe(true)
    expect(entryCoversUrl(site, 'http://EXAMPLE.com:8080/')).toBe(true)
    expect(entryCoversUrl(site, 'https://evil-example.com/')).toBe(false)
    expect(entryCoversUrl(site, 'chrome://bookmarks')).toBe(false)
  })
  it('exact entries cover only the same normalized address', () => {
    const exact = createEntry({url: 'https://example.org/p?q=1', matchMode: 'exact'}, NOW)
    expect(entryCoversUrl(exact, 'http://www.example.org/p?q=1#h')).toBe(true)
    expect(entryCoversUrl(exact, 'https://example.org/p')).toBe(false)
    expect(entryCoversUrl(exact, 'https://example.org/p/?q=1')).toBe(true)
  })
  it('extra hosts cover themselves and their subdomains in either mode', () => {
    for (const matchMode of ['site', 'exact'] as const) {
      const e = createEntry({url: 'https://example.org/p', matchMode, extraHosts: ['twimg.com', 'pay.example.net']}, NOW)
      expect(entryCoversUrl(e, 'https://video.twimg.com/v.mp4')).toBe(true)
      expect(entryCoversUrl(e, 'http://www.pay.example.net/checkout?o=1')).toBe(true)
      expect(entryCoversUrl(e, 'https://example.net/')).toBe(false)
      expect(entryCoversUrl(e, 'https://evil-twimg.com/')).toBe(false)
      expect(entryCoversUrl(e, 'https://example.org/other')).toBe(matchMode === 'site')
    }
  })
})

describe('migrateVaultData', () => {
  it('accepts a valid payload and drops unknown settings', () => {
    const data = {...emptyVaultData(), entries: [createEntry({url: 'example.com'}, NOW, 'x')]}
    expect(migrateVaultData(JSON.parse(JSON.stringify(data)))).toEqual(data)
    expect(migrateVaultData({version: 1, entries: [], settings: {extra: 1}}).settings).toEqual({})
    expect(migrateVaultData({version: 1, entries: []}).settings).toEqual({})
  })
  it('drops the retired open-mode setting from older payloads', () => {
    for (const openMode of ['current', 'newTab', 'incognito', 'teleport']) {
      for (const version of [1, 4]) {
        const out = migrateVaultData({version, entries: [], settings: {openMode, skipSaveNotice: true}})
        expect(out.settings).toEqual({skipSaveNotice: true})
      }
    }
  })
  it('upgrades v1 entries with empty extra hosts and drops note / tags; v2 entries must carry extra hosts', () => {
    const current = createEntry({url: 'example.com'}, NOW, 'x')
    const v1Entry: Record<string, unknown> = {...current, note: 'n', tags: ['t']}
    delete v1Entry.extraHosts
    expect(migrateVaultData({version: 1, entries: [v1Entry]})).toEqual({
      version: 5,
      entries: [current],
      settings: {}
    })
    expect(() => migrateVaultData({version: 1, entries: [{...v1Entry, tags: undefined}]})).toThrow()
    expect(() => migrateVaultData({version: 2, entries: [v1Entry]})).toThrow()
    expect(() => migrateVaultData({version: 2, entries: [{...v1Entry, extraHosts: [1]}]})).toThrow()
  })
  it('upgrades v2 entries by dropping note and tags', () => {
    const current = {...createEntry({url: 'example.com', extraHosts: ['cdn.test']}, NOW, 'x'), lastOpenedAt: NOW + 1}
    const v2Entry = {...current, note: 'n', tags: ['a', 'b']}
    const out = migrateVaultData({version: 2, entries: [v2Entry]})
    expect(out.version).toBe(5)
    expect(out.entries).toEqual([current])
    expect(out.entries[0]).not.toHaveProperty('note')
    expect(out.entries[0]).not.toHaveProperty('tags')
    expect(() => migrateVaultData({version: 2, entries: [{...current}]})).toThrow()
  })
  it('upgrades v3 entries without icons; v4 keeps valid icons and drops the rest', () => {
    const current = {...createEntry({url: 'example.com', extraHosts: ['cdn.test']}, NOW, 'x'), lastOpenedAt: NOW + 1}
    const v3 = migrateVaultData({version: 3, entries: [{...current, icon: ICON}]})
    expect(v3.version).toBe(5)
    expect(v3.entries).toEqual([current])
    const withIcon = {...current, icon: ICON}
    expect(migrateVaultData({version: 4, entries: [withIcon]}).entries).toEqual([withIcon])
    for (const icon of ['https://example.com/favicon.ico', 'data:image/svg+xml;base64,PHN2Zz4=']) {
      expect(migrateVaultData({version: 4, entries: [{...current, icon}]}).entries).toEqual([current])
    }
    expect(() => migrateVaultData({version: 4, entries: [{...current, icon: 1}]})).toThrow()
    expect(() => migrateVaultData({version: 4, entries: [{...current, extraHosts: undefined}]})).toThrow()
  })
  it('keeps the optional save-notice flag only when it is a boolean', () => {
    const data = updateSettings(emptyVaultData(), {skipSaveNotice: true})
    expect(migrateVaultData(JSON.parse(JSON.stringify(data))).settings).toEqual({skipSaveNotice: true})
    expect(migrateVaultData({version: 1, entries: [], settings: {skipSaveNotice: 'yes'}}).settings).toEqual({})
    expect(emptyVaultData().settings).not.toHaveProperty('skipSaveNotice')
  })
  it('keeps the optional save-check flag only when it is a boolean', () => {
    const data = updateSettings(emptyVaultData(), {skipSaveCheck: true})
    expect(migrateVaultData(JSON.parse(JSON.stringify(data))).settings).toEqual({skipSaveCheck: true})
    expect(migrateVaultData({version: 4, entries: [], settings: {skipSaveCheck: 1}}).settings).toEqual({})
    expect(emptyVaultData().settings).not.toHaveProperty('skipSaveCheck')
  })
  it('keeps the optional cover-notice flag only when it is a boolean', () => {
    const data = updateSettings(emptyVaultData(), {skipCoverNotice: true})
    expect(migrateVaultData(JSON.parse(JSON.stringify(data))).settings).toEqual({skipCoverNotice: true})
    expect(migrateVaultData({version: 4, entries: [], settings: {skipCoverNotice: 'no'}}).settings).toEqual({})
    expect(emptyVaultData().settings).not.toHaveProperty('skipCoverNotice')
  })
  it('rejects malformed payloads and unknown versions', () => {
    const cases: [unknown, string][] = [
      [null, 'invalid-data'],
      [{version: 1, entries: [{id: 1}]}, 'invalid-data'],
      [{version: 1, entries: 'x'}, 'invalid-data'],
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

describe('bookmarks', () => {
  const site = (id = 's') => createEntry({url: 'example.com', title: 'Site', extraHosts: ['pay.example.net']}, NOW, id)
  const bm = (url: string, title = '', id = url) => ({id, url, title})

  it('fit only site entries that cover them', () => {
    expect(bookmarkFits(site(), 'https://example.com/book/1')).toBe(true)
    expect(bookmarkFits(site(), 'https://m.example.com/x')).toBe(true)
    expect(bookmarkFits(site(), 'https://pay.example.net/order')).toBe(true)
    expect(bookmarkFits(site(), 'https://example.org/')).toBe(false)
    expect(bookmarkFits(site(), 'ftp://example.com/')).toBe(false)
    const exact = createEntry({url: 'example.com/a', matchMode: 'exact', extraHosts: ['example.com']}, NOW)
    expect(bookmarkFits(exact, 'https://example.com/b')).toBe(false)
  })

  it('createEntry / editEntry keep fitting bookmarks, drop repeats, and refuse ones out of scope', () => {
    const e = createEntry(
      {url: 'example.com/', bookmarks: [bm('https://example.com/a', ' A '), bm('https://example.com/a/', 'again'), bm('https://example.com')]},
      NOW
    )
    expect(e.bookmarks).toEqual([{id: 'https://example.com/a', url: 'https://example.com/a', title: 'A'}])
    expect(editEntry(e, {url: 'example.com', title: 'T'}).bookmarks).toEqual(e.bookmarks)
    for (const patch of [{url: 'example.org'}, {url: 'example.com', matchMode: 'exact' as const}]) {
      try {
        editEntry(e, patch)
        expect.unreachable()
      } catch (error) {
        expect(isCoreError(error, 'bookmark-out-of-scope')).toBe(true)
      }
    }
    expect(editEntry(e, {url: 'example.org', bookmarks: []}).bookmarks).toEqual([])
    expect(bookmarksOutOfScope({url: 'https://example.org/', matchMode: 'site'}, e.bookmarks)).toEqual(e.bookmarks)
  })

  it('addBookmark appends, retitles a repeat, ignores the entry URL, refuses other sites', () => {
    const e = site()
    const one = addBookmark(e, {url: 'example.com/book/1', title: 'Ch 1'}, 'b1')
    expect(one.bookmarks).toEqual([{id: 'b1', url: 'https://example.com/book/1', title: 'Ch 1'}])
    expect(addBookmark(one, {url: 'https://example.com/book/1/', title: 'Ch 1 again'}, 'b2').bookmarks).toEqual([
      {id: 'b1', url: 'https://example.com/book/1', title: 'Ch 1 again'}
    ])
    expect(addBookmark(e, {url: 'https://www.example.com/'})).toBe(e)
    expect(() => addBookmark(e, {url: 'example.org/x'})).toThrow()
    expect(() => addBookmark(e, {url: ''})).toThrow()
  })

  it('moveEntryUrl points the entry at another covered page and keeps what it protected', () => {
    const e = {...addBookmark(site(), {url: 'example.com/book/2'}, 'b2'), icon: ICON, openCount: 4}
    const moved = moveEntryUrl(e, 'https://example.com/book/2')
    expect(moved).toMatchObject({id: 's', title: 'Site', url: 'https://example.com/book/2', openCount: 4, icon: ICON, bookmarks: []})
    expect(moved.extraHosts).toEqual(['pay.example.net'])
    const sub = moveEntryUrl(site(), 'https://m.example.com/x')
    expect(sub.extraHosts).toEqual(['pay.example.net', 'example.com'])
    expect(widensScope(site(), sub)).toBe(false)
    expect(entryCoversUrl(sub, 'https://example.com/')).toBe(true)
    expect(() => moveEntryUrl(site(), 'https://example.org/')).toThrow()
    // An old entry titled with its address stays untitled instead of showing it.
    expect(moveEntryUrl({...site(), title: 'example.com'}, 'https://example.com/b').title).toBe('')
  })

  it('bookmarkTargets: covering site entries, active ones first, else paused ones', () => {
    const a = site('a')
    const b = createEntry({url: 'm.example.com'}, NOW, 'b')
    const exact = createEntry({url: 'example.com/x', matchMode: 'exact'}, NOW, 'x')
    const other = createEntry({url: 'example.org'}, NOW, 'o')
    expect(bookmarkTargets([a, b, exact, other], 'https://m.example.com/1').map((e) => e.id)).toEqual(['a', 'b'])
    expect(bookmarkTargets([a, exact], 'https://example.com/x').map((e) => e.id)).toEqual(['a'])
    expect(bookmarkTargets([{...a, paused: true}, b], 'https://m.example.com/1').map((e) => e.id)).toEqual(['b'])
    expect(bookmarkTargets([{...a, paused: true}], 'https://example.com/1').map((e) => e.id)).toEqual(['a'])
    expect(bookmarkTargets([a, other], 'https://example.net/')).toEqual([])
  })

  it('searchEntries also matches bookmark titles and URLs', () => {
    const e = addBookmark(site(), {url: 'example.com/novel/77', title: 'Chapter Seven'})
    expect(searchEntries([e], 'seven')).toEqual([e])
    expect(searchEntries([e], 'novel/77')).toEqual([e])
  })

  it('round-trip through the payload; v4 entries get none; bad or uncovered ones are dropped', () => {
    const e = addBookmark(site(), {url: 'example.com/a', title: 'A'}, 'b1')
    const data = addEntry(emptyVaultData(), e)
    expect(migrateVaultData(JSON.parse(JSON.stringify(data)))).toEqual(data)
    const v4: Record<string, unknown> = {...site()}
    delete v4.bookmarks
    expect(migrateVaultData({version: 4, entries: [v4]}).entries[0]!.bookmarks).toEqual([])
    const bad = [bm('https://example.org/x'), {id: 1, url: 'https://example.com/b', title: ''}, bm('javascript:alert(1)'), 'x', bm('https://example.com/c')]
    expect(migrateVaultData({version: 5, entries: [{...site(), bookmarks: bad}]}).entries[0]!.bookmarks).toEqual([bm('https://example.com/c')])
    expect(() => migrateVaultData({version: 5, entries: [v4]})).toThrow()
    expect(() => migrateVaultData({version: 5, entries: [{...site(), bookmarks: {}}]})).toThrow()
  })

  it('importUrls: in site mode covered URLs become bookmarks of active entries', () => {
    const existing = site('e')
    const paused = {...createEntry({url: 'example.org'}, NOW, 'p'), paused: true as const}
    const out = importUrls(
      [existing, paused],
      [
        {url: 'https://example.com/book/1', title: 'Ch 1'},
        {url: 'https://example.com/', title: 'Home'},
        {url: 'https://new.test/', title: 'New'},
        {url: 'https://new.test/page', title: 'Page'},
        {url: 'https://example.org/', title: 'Paused'},
        {url: 'https://sub.example.org/', title: 'Under paused'},
        {url: 'ftp://x', title: 'Bad'}
      ],
      'site',
      NOW
    )
    expect(out.updated.map((e) => [e.id, e.bookmarks.map((b) => b.title)])).toEqual([['e', ['Ch 1']]])
    expect(out.added.map((e) => [e.url, e.bookmarks.map((b) => b.title)])).toEqual([
      ['https://new.test/', ['Page']],
      ['https://sub.example.org/', []]
    ])
    expect([...out.pausedDuplicates]).toEqual([[4, 'p']])
    const exact = importUrls([existing], [{url: 'https://example.com/book/1', title: ''}], 'exact', NOW)
    expect(exact.added.map((e) => e.url)).toEqual(['https://example.com/book/1'])
    expect(exact.updated).toEqual([])
  })
})
