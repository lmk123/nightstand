import {describe, expect, it} from 'vitest'
import {
  activeEntries,
  activeEntriesCoverUrl,
  addEntry,
  coveredByOtherEntries,
  createEntry,
  editEntry,
  entryCoversUrl,
  entryKey,
  emptyVaultData,
  findDuplicate,
  groupOf,
  isCoreError,
  isEntryIcon,
  isGroupPaused,
  isUntitled,
  protectsNew,
  joinsPausedGroup,
  MAX_ENTRY_ICON_LENGTH,
  migrateVaultData,
  recordOpen,
  removeEntry,
  replaceEntry,
  sameSiteIcon,
  searchEntries,
  setEntryIcons,
  setGroupPaused,
  siteGroups,
  updateSettings,
  visibleEntries,
  widensScope,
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
      createdAt: NOW,
      openCount: 0
    })
  })
  it('a rule entry is always a site entry', () => {
    expect(createEntry({url: 'cdn.test', rule: true, matchMode: 'exact'}, NOW)).toMatchObject({matchMode: 'site', rule: true})
    expect(createEntry({url: 'cdn.test', rule: false}, NOW)).not.toHaveProperty('rule')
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

describe('editEntry', () => {
  it('keeps identity and usage stats', () => {
    const e = {...createEntry({url: 'example.com'}, NOW, 'id1'), openCount: 3, lastOpenedAt: NOW + 5}
    const edited = editEntry(e, {url: 'example.org', title: 'Org'})
    expect(edited).toMatchObject({id: 'id1', createdAt: NOW, openCount: 3, lastOpenedAt: NOW + 5, url: 'https://example.org/', title: 'Org', matchMode: 'site'})
  })
  it('keeps the rule flag unless the patch changes it', () => {
    const e = createEntry({url: 'cdn.test', rule: true}, NOW)
    expect(editEntry(e, {url: 'cdn.test'}).rule).toBe(true)
    expect(editEntry(e, {url: 'cdn.test', rule: false})).not.toHaveProperty('rule')
    expect(editEntry(createEntry({url: 'example.com'}, NOW), {url: 'example.com', rule: true}).rule).toBe(true)
  })
  it('keeps the icon on the same host and drops it for a new one', () => {
    const e = {...createEntry({url: 'example.com'}, NOW), icon: ICON}
    expect(editEntry(e, {url: 'https://example.com/other', title: 'T'}).icon).toBe(ICON)
    expect(editEntry(e, {url: 'example.com', matchMode: 'exact'}).icon).toBe(ICON)
    expect(editEntry(e, {url: 'example.org'})).not.toHaveProperty('icon')
    expect(editEntry(createEntry({url: 'example.com'}, NOW), {url: 'example.com'})).not.toHaveProperty('icon')
  })
})

describe('site groups', () => {
  const entry = (url: string, id: string, extra: Partial<VaultEntry> = {}): VaultEntry => ({
    ...createEntry({url}, NOW, id),
    ...extra
  })
  it('groups by the shortest host or parent domain that some entry has', () => {
    const entries = [
      entry('https://m.example.com/a', 'm'),
      entry('https://example.org/', 'org'),
      entry('https://example.com/b', 'root', {matchMode: 'exact'}),
      entry('https://a.example.net/', 'a'),
      entry('https://b.example.net/', 'b')
    ]
    expect(siteGroups(entries).map((g) => [g.key, g.entries.map((e) => e.id)])).toEqual([
      ['example.com', ['m', 'root']],
      ['example.org', ['org']],
      ['a.example.net', ['a']],
      ['b.example.net', ['b']]
    ])
    expect(groupOf(entries, 'root').map((e) => e.id)).toEqual(['m', 'root'])
    expect(groupOf(entries, 'missing')).toEqual([])
  })
  it('groups a filtered list as the whole vault groups it', () => {
    const rule = entry('https://example.net/', 'rule', {rule: true})
    const a = entry('https://a.example.net/', 'a')
    const b = entry('https://b.example.net/', 'b')
    const all = [rule, a, b]
    expect(siteGroups(visibleEntries(all, false), all).map((g) => [g.key, g.entries.map((e) => e.id)])).toEqual([
      ['example.net', ['a', 'b']]
    ])
  })
  it('pauses and resumes a whole group without touching the rest', () => {
    const data = {...emptyVaultData(), entries: [
      entry('https://example.com/a', 'a'),
      entry('https://mail.example.com/', 'mail'),
      entry('https://example.org/', 'org')
    ]}
    const paused = setGroupPaused(data, 'mail', true)
    expect(paused.entries.map((e) => e.paused === true)).toEqual([true, true, false])
    expect(data.entries.every((e) => e.paused === undefined)).toBe(true)
    expect(activeEntries(paused.entries).map((e) => e.id)).toEqual(['org'])
    expect(isGroupPaused(paused.entries, 'a')).toBe(true)
    expect(isGroupPaused(paused.entries, 'org')).toBe(false)
    const resumed = setGroupPaused(paused, 'a', false)
    expect(resumed.entries.every((e) => !('paused' in e))).toBe(true)
  })
  it('a group with only some entries paused counts as active', () => {
    const entries = [entry('https://example.com/a', 'a', {paused: true}), entry('https://example.com/b', 'b')]
    expect(isGroupPaused(entries, 'a')).toBe(false)
  })
  it('joinsPausedGroup: a new entry joins a paused site, including one it merges', () => {
    const paused = [entry('https://example.com/a', 'a', {paused: true})]
    expect(joinsPausedGroup(paused, 'https://example.com/b')).toBe(true)
    expect(joinsPausedGroup(paused, 'https://mail.example.com/')).toBe(true)
    expect(joinsPausedGroup(paused, 'https://example.org/')).toBe(false)
    expect(joinsPausedGroup([], 'https://example.org/')).toBe(false)
    const split = [
      entry('https://a.example.net/', 'a', {paused: true}),
      entry('https://b.example.net/', 'b')
    ]
    expect(joinsPausedGroup(split, 'https://a.example.net/x')).toBe(true)
    expect(joinsPausedGroup(split, 'https://example.net/')).toBe(false)
  })
  it('joinsPausedGroup: an entry moved to a URL doesn\'t count itself', () => {
    const entries = [entry('https://example.com/a', 'a', {paused: true}), entry('https://example.org/', 'o')]
    expect(joinsPausedGroup(entries, 'https://example.com/b', 'o')).toBe(true)
    // Alone on its site, moving within it joins nothing paused.
    expect(joinsPausedGroup(entries, 'https://example.com/b', 'a')).toBe(false)
    expect(joinsPausedGroup(entries, 'https://example.org/x', 'o')).toBe(false)
  })
})

describe('pausing entries', () => {
  it('an edit keeps the entry paused', () => {
    const e: VaultEntry = {...createEntry({url: 'example.com'}, NOW), paused: true}
    expect(editEntry(e, {url: 'example.org', title: 'T'}).paused).toBe(true)
    expect(editEntry(createEntry({url: 'example.com'}, NOW), {url: 'example.com'})).not.toHaveProperty('paused')
  })
  it('replacing an entry keeps the paused state the vault has', () => {
    const a = createEntry({url: 'example.com'}, NOW, 'a')
    const paused = setGroupPaused(addEntry(emptyVaultData(), a), 'a', true)
    // A form opened before the pause saves an active copy: it stays paused.
    expect(replaceEntry(paused, {...a, title: 'T'}).entries[0]).toMatchObject({title: 'T', paused: true})
    // A form opened before the resume saves a paused copy: it stays active.
    const resumed = setGroupPaused(paused, 'a', false)
    expect(replaceEntry(resumed, {...a, title: 'T', paused: true}).entries[0]).not.toHaveProperty('paused')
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
    expect(migrateVaultData(JSON.parse(JSON.stringify({version: 5, entries: [paused], settings: {}}))).entries).toEqual([paused])
    for (const value of [false, 'yes', 1, null]) {
      expect(migrateVaultData({version: 5, entries: [{...current, paused: value}]}).entries).toEqual([current])
    }
  })
})

describe('coveredByOtherEntries', () => {
  it('is true only when another entry alone covers everything this one does', () => {
    const a = createEntry({url: 'example.com/a'}, NOW, 'a')
    const b = createEntry({url: 'example.com/b'}, NOW, 'b')
    const page = createEntry({url: 'example.com/p', matchMode: 'exact'}, NOW, 'page')
    const mail = createEntry({url: 'mail.example.com'}, NOW, 'mail')
    expect(coveredByOtherEntries([a, b], 'a')).toBe(true)
    expect(coveredByOtherEntries([a], 'a')).toBe(false)
    expect(coveredByOtherEntries([a, page], 'page')).toBe(true)
    expect(coveredByOtherEntries([a, page], 'a')).toBe(false)
    expect(coveredByOtherEntries([a, mail], 'mail')).toBe(true)
    expect(coveredByOtherEntries([a, mail], 'a')).toBe(false)
  })
  it('an active entry counts only active ones; a paused one counts any', () => {
    const a = createEntry({url: 'example.com/a'}, NOW, 'a')
    const b = createEntry({url: 'example.com/b'}, NOW, 'b')
    expect(coveredByOtherEntries([a, {...b, paused: true}], 'a')).toBe(false)
    expect(coveredByOtherEntries([{...a, paused: true}, {...b, paused: true}], 'a')).toBe(true)
    expect(coveredByOtherEntries([{...a, paused: true}, b], 'a')).toBe(true)
  })
})

describe('protectsNew', () => {
  it('is false for a new bookmark on a site an active entry already protects', () => {
    const site = createEntry({url: 'example.com/a'}, NOW, 'a')
    expect(protectsNew([site], createEntry({url: 'example.com/chapter-2'}, NOW))).toBe(false)
    expect(protectsNew([site], createEntry({url: 'mail.example.com/x', matchMode: 'exact'}, NOW))).toBe(false)
    expect(protectsNew([{...site, paused: true}], createEntry({url: 'example.com/b'}, NOW))).toBe(true)
    expect(protectsNew([site], createEntry({url: 'example.org'}, NOW))).toBe(true)
    expect(protectsNew([], createEntry({url: 'example.org'}, NOW))).toBe(true)
  })
  it('an edit protects something new only if it widens its own scope and no other entry covers it', () => {
    const a = createEntry({url: 'example.com/a'}, NOW, 'a')
    const page = createEntry({url: 'example.org/p', matchMode: 'exact'}, NOW, 'page')
    expect(protectsNew([a, page], editEntry(a, {url: 'example.com/b'}), a)).toBe(false)
    expect(protectsNew([a, page], editEntry(a, {url: 'example.org'}), a)).toBe(true)
    expect(protectsNew([a, page], editEntry(page, {url: 'example.com/z'}), page)).toBe(false)
    // Its own old scope doesn't count as another entry's.
    expect(protectsNew([page], editEntry(page, {url: 'example.org/p', matchMode: 'site'}), page)).toBe(true)
  })
})

describe('sameSiteIcon and visibleEntries', () => {
  it('reuses an icon from an entry on the same host, else the nearest parent domain', () => {
    const OTHER = 'data:image/png;base64,QUJD'
    const entries = [
      createEntry({url: 'example.com/a'}, NOW, 'a'),
      {...createEntry({url: 'https://www.example.com/b'}, NOW, 'b'), icon: ICON},
      {...createEntry({url: 'mail.example.org'}, NOW, 'c'), icon: ICON},
      {...createEntry({url: 'm.example.com'}, NOW, 'd'), icon: OTHER}
    ]
    expect(sameSiteIcon(entries, 'https://example.com/new')).toBe(ICON)
    expect(sameSiteIcon(entries, 'https://m.example.com/x')).toBe(OTHER)
    expect(sameSiteIcon(entries, 'https://read.m.example.com/x')).toBe(OTHER)
    expect(sameSiteIcon(entries, 'https://read.example.com/x')).toBe(ICON)
    // Not a child domain's icon.
    expect(sameSiteIcon(entries, 'https://example.org/')).toBeUndefined()
    expect(sameSiteIcon(entries, 'chrome://x')).toBeUndefined()
  })
  it('hides rule entries unless asked', () => {
    const entries = [createEntry({url: 'example.com'}, NOW, 'a'), createEntry({url: 'cdn.test', rule: true}, NOW, 'r')]
    expect(visibleEntries(entries, false).map((e) => e.id)).toEqual(['a'])
    expect(visibleEntries(entries, true).map((e) => e.id)).toEqual(['a', 'r'])
  })
  it('shows a paused rule whose site has no bookmark to resume it from', () => {
    const site = createEntry({url: 'example.com'}, NOW, 'a')
    const lone = {...createEntry({url: 'cdn.test', rule: true}, NOW, 'r'), paused: true as const}
    const sub = {...createEntry({url: 'video.example.com', rule: true}, NOW, 's'), paused: true as const}
    expect(visibleEntries([site, lone], false).map((e) => e.id)).toEqual(['a', 'r'])
    // Resumed with its site's bookmark, so it stays hidden.
    expect(visibleEntries([{...site, paused: true}, sub], false).map((e) => e.id)).toEqual(['a'])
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
  it('findDuplicate: bookmarks by normalized address whatever the mode, rules by host', () => {
    const entries = [
      createEntry({url: 'https://www.example.com/a'}, NOW, 'site'),
      createEntry({url: 'https://example.org/p?q=1#x', matchMode: 'exact'}, NOW, 'exact'),
      createEntry({url: 'https://cdn.test/x', rule: true}, NOW, 'rule')
    ]
    expect(findDuplicate(entries, {url: 'http://EXAMPLE.com/a'})?.id).toBe('site')
    expect(findDuplicate(entries, {url: 'https://example.com/other'})).toBeUndefined()
    expect(findDuplicate(entries, {url: 'https://example.org/p?q=1'})?.id).toBe('exact')
    expect(findDuplicate(entries, {url: 'https://example.org/p/?q=1'})?.id).toBe('exact')
    expect(findDuplicate(entries, {url: 'https://example.com/a'}, 'site')).toBeUndefined()
    expect(findDuplicate(entries, {url: 'https://cdn.test/', rule: true})?.id).toBe('rule')
    expect(findDuplicate(entries, {url: 'https://cdn.test/x'})).toBeUndefined()
    expect(findDuplicate(entries, {url: 'https://example.com/a', rule: true})).toBeUndefined()
    expect(entryKey({url: 'chrome://x'})).toBeNull()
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
})

describe('widensScope', () => {
  it('is true for a new entry, a new site, or a new URL', () => {
    const e = createEntry({url: 'example.com'}, NOW, 'x')
    expect(widensScope(undefined, e)).toBe(true)
    expect(widensScope(e, editEntry(e, {url: 'example.org'}))).toBe(true)
    expect(widensScope(e, editEntry(e, {url: 'example.org/a', matchMode: 'exact'}))).toBe(true)
  })
  it('is true when an exact URL becomes a site, another URL, or a parent site', () => {
    const exact = createEntry({url: 'example.com/a', matchMode: 'exact'}, NOW, 'x')
    expect(widensScope(exact, editEntry(exact, {url: 'example.com/a', matchMode: 'site'}))).toBe(true)
    expect(widensScope(exact, editEntry(exact, {url: 'example.com/b'}))).toBe(true)
    const sub = createEntry({url: 'mail.example.com'}, NOW, 'y')
    expect(widensScope(sub, editEntry(sub, {url: 'example.com'}))).toBe(true)
  })
  it('is false when only the title or the page on the same site changes', () => {
    const e = createEntry({url: 'example.com'}, NOW, 'x')
    expect(widensScope(e, editEntry(e, {url: 'https://www.example.com/other', title: 'New'}))).toBe(false)
    expect(widensScope(e, createEntry({url: 'example.com/chapter-52'}, NOW))).toBe(false)
  })
  it('is false when the scope narrows to pages already protected', () => {
    const e = createEntry({url: 'example.com'}, NOW, 'x')
    expect(widensScope(e, editEntry(e, {url: 'example.com/a', matchMode: 'exact'}))).toBe(false)
    expect(widensScope(e, editEntry(e, {url: 'mail.example.com'}))).toBe(false)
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
      for (const version of [1, 4, 5]) {
        const out = migrateVaultData({version, entries: [], settings: {openMode, skipSaveNotice: true}})
        expect(out.settings).toEqual({skipSaveNotice: true})
      }
    }
  })
  it('upgrades v1 entries and drops note / tags; v2 entries must carry extra hosts', () => {
    const current = createEntry({url: 'example.com'}, NOW, 'x')
    const v1Entry: Record<string, unknown> = {...current, note: 'n', tags: ['t']}
    expect(migrateVaultData({version: 1, entries: [v1Entry]})).toEqual({
      version: 5,
      entries: [current],
      settings: {}
    })
    expect(() => migrateVaultData({version: 1, entries: [{...v1Entry, tags: undefined}]})).toThrow()
    expect(() => migrateVaultData({version: 2, entries: [v1Entry]})).toThrow()
    expect(() => migrateVaultData({version: 2, entries: [{...v1Entry, extraHosts: [1]}]})).toThrow()
  })
  it('turns v2–v4 extra hosts into rule entries right after their entry', () => {
    const current = {...createEntry({url: 'example.com', title: 'Site'}, NOW, 'x'), lastOpenedAt: NOW + 1, openCount: 4}
    const rule = (host: string): VaultEntry => ({
      id: `x~${host}`,
      url: `https://${host}/`,
      title: 'Site',
      matchMode: 'site',
      createdAt: NOW,
      openCount: 0,
      rule: true
    })
    const old = {...current, extraHosts: ['cdn.test', 'pay.test']}
    const expected = [current, rule('cdn.test'), rule('pay.test')]
    const v2 = migrateVaultData({version: 2, entries: [{...old, note: 'n', tags: ['a']}]})
    expect(v2.version).toBe(5)
    expect(v2.entries).toEqual(expected)
    expect(migrateVaultData({version: 3, entries: [old]}).entries).toEqual(expected)
    expect(migrateVaultData({version: 4, entries: [old]}).entries).toEqual(expected)
    // The same payload opened twice gives the same ids.
    expect(migrateVaultData({version: 4, entries: [old]}).entries.map((e) => e.id)).toEqual(expected.map((e) => e.id))
  })
  it('extra-host rules start active, skip the own host and merge hosts shared by several entries', () => {
    const a = {...createEntry({url: 'example.com'}, NOW, 'a'), extraHosts: ['example.com', 'cdn.test'], paused: true}
    const b = {...createEntry({url: 'example.org/p', matchMode: 'exact'}, NOW, 'b'), extraHosts: ['cdn.test', 'example.org']}
    const out = migrateVaultData({version: 4, entries: [a, b]}).entries
    expect(out.map((e) => [e.id, e.paused === true, e.rule === true])).toEqual([
      ['a', true, false],
      // Active although `a` is paused: it is its own site group, so resuming
      // `a` wouldn't resume it, and `b` still protected the host in v4.
      ['a~cdn.test', false, true],
      ['b', false, false],
      // An exact entry doesn't cover its own site, so its host becomes a rule.
      ['b~example.org', false, true]
    ])
    // Paused alone, its extra host still comes out active.
    const alone = migrateVaultData({version: 4, entries: [a]}).entries
    expect(alone.find((e) => e.rule)?.paused).toBeUndefined()
  })
  it('an extra host on a paused entry\'s own site stays paused with it', () => {
    const page = {
      ...createEntry({url: 'example.com/p', matchMode: 'exact'}, NOW, 'p'),
      extraHosts: ['video.example.com', 'cdn.test'],
      paused: true
    }
    const out = migrateVaultData({version: 4, entries: [page]}).entries
    expect(out.map((e) => [e.id, e.paused === true])).toEqual([
      ['p', true],
      // Same site group as `p`: resuming it resumes the rule too.
      ['p~video.example.com', true],
      ['p~cdn.test', false]
    ])
  })
  it('merges entries that only became duplicates in v5 without narrowing protection', () => {
    const exact = {
      ...createEntry({url: 'https://example.com/', title: '', matchMode: 'exact'}, NOW, 'e'),
      lastOpenedAt: NOW + 5,
      openCount: 2,
      icon: ICON,
      paused: true as const
    }
    const site = {...createEntry({url: 'example.com', title: 'Site'}, NOW - 1, 's'), openCount: 3}
    const other = createEntry({url: 'example.com/other', matchMode: 'exact'}, NOW, 'o')
    const out = migrateVaultData({version: 4, entries: [exact, site, other].map((e) => ({...e, extraHosts: []}))}).entries
    expect(out).toEqual([
      {
        id: 'e',
        url: 'https://example.com/',
        title: 'Site',
        matchMode: 'site',
        createdAt: NOW - 1,
        lastOpenedAt: NOW + 5,
        openCount: 5,
        icon: ICON
      },
      other
    ])
    // Paused only when every copy was.
    const bothPaused = migrateVaultData({
      version: 4,
      entries: [exact, {...site, paused: true}].map((e) => ({...e, extraHosts: []}))
    }).entries
    expect(bothPaused.map((e) => e.paused)).toEqual([true])
    // v1 payloads could hold the same pair too.
    const v1 = [exact, site].map((e) => {
      const copy: Partial<VaultEntry> & {tags: string[]} = {...e, tags: []}
      delete copy.icon
      delete copy.paused
      return copy
    })
    expect(migrateVaultData({version: 1, entries: v1}).entries.map((e) => [e.id, e.matchMode])).toEqual([['e', 'site']])
  })
  it('upgrades v3 entries without icons; v4 keeps valid icons and drops the rest', () => {
    const current = {...createEntry({url: 'example.com'}, NOW, 'x'), lastOpenedAt: NOW + 1}
    const old = {...current, extraHosts: []}
    const v3 = migrateVaultData({version: 3, entries: [{...old, icon: ICON}]})
    expect(v3.entries).toEqual([current])
    const withIcon = {...current, icon: ICON}
    expect(migrateVaultData({version: 4, entries: [{...old, icon: ICON}]}).entries).toEqual([withIcon])
    for (const icon of ['https://example.com/favicon.ico', 'data:image/svg+xml;base64,PHN2Zz4=']) {
      expect(migrateVaultData({version: 4, entries: [{...old, icon}]}).entries).toEqual([current])
    }
    expect(() => migrateVaultData({version: 4, entries: [{...old, icon: 1}]})).toThrow()
    expect(() => migrateVaultData({version: 4, entries: [current]})).toThrow()
  })
  it('v5 keeps a rule flag only when it is true on a site entry, and drops leftover extra hosts', () => {
    const rule = createEntry({url: 'cdn.test', rule: true}, NOW, 'r')
    expect(migrateVaultData(JSON.parse(JSON.stringify({version: 5, entries: [rule]}))).entries).toEqual([rule])
    const plain = createEntry({url: 'cdn.test'}, NOW, 'r')
    expect(migrateVaultData({version: 5, entries: [{...plain, rule: 'yes'}]}).entries).toEqual([plain])
    const exact = createEntry({url: 'cdn.test/a', matchMode: 'exact'}, NOW, 'e')
    expect(migrateVaultData({version: 5, entries: [{...exact, rule: true}]}).entries).toEqual([exact])
    expect(migrateVaultData({version: 5, entries: [{...plain, extraHosts: ['x.test']}]}).entries).toEqual([plain])
    expect(() => migrateVaultData({version: 5, entries: [{...plain, icon: 1}]})).toThrow()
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
  it('keeps the list view only when it is a known value', () => {
    const data = updateSettings(emptyVaultData(), {listView: 'site'})
    expect(migrateVaultData(JSON.parse(JSON.stringify(data))).settings).toEqual({listView: 'site'})
    expect(migrateVaultData({version: 5, entries: [], settings: {listView: 'grid'}}).settings).toEqual({})
    expect(emptyVaultData().settings).not.toHaveProperty('listView')
  })
  it('keeps the show-rules flag only when it is a boolean', () => {
    const data = updateSettings(emptyVaultData(), {showRules: true})
    expect(migrateVaultData(JSON.parse(JSON.stringify(data))).settings).toEqual({showRules: true})
    expect(migrateVaultData({version: 5, entries: [], settings: {showRules: 1}}).settings).toEqual({})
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
