import type {ElementHandle, Page} from 'puppeteer-core'
import {afterAll, beforeAll, describe, expect, it} from 'vitest'
import {historyUrls, launchChrome, openPopup, storageSnapshot, visit, type ChromeSession} from './support/chrome'
import {hasChrome} from './support/env'
import {
  addEntry,
  clickText,
  hasText,
  listItems,
  onboard,
  openSettings,
  setSwitch,
  submitUnlock,
  switchOn,
  waitText
} from './support/popup'
import {startTestServer} from './support/server'
import {cleanupTemp} from './support/temp'

// Several entries may share a site; a rule-only entry is cleaned like any
// whole-site entry but hidden from the list unless rules are shown.

/** The current tab as the popup sees it (in e2e the popup is itself the active tab). */
function fakeCurrentTab(p: Page, url: string, title: string) {
  return p.evaluate(
    (url, title) => {
      chrome.tabs.query = (async () => [{url, title, active: true}]) as unknown as typeof chrome.tabs.query
    },
    url,
    title
  )
}

/** Clicks the button labelled `label` on the list row that mentions `text`. */
async function clickRowButton(p: Page, text: string, label: string) {
  const rows = await p.$$('ul li')
  for (const row of rows) {
    if (!(await row.evaluate((el) => el.textContent ?? '')).includes(text)) continue
    const button = await row.$(`button[aria-label^="${label}"]`)
    if (button) return button.click()
  }
  throw new Error(`no "${label}" on a row with "${text}"`)
}

describe.skipIf(!hasChrome)('entries, rules and the list (Chrome)', () => {
  let s: ChromeSession
  let server: Awaited<ReturnType<typeof startTestServer>>

  beforeAll(async () => {
    server = await startTestServer()
    s = await launchChrome({serverPort: server.port})
  })
  afterAll(async () => {
    await s?.browser.close()
    await server?.close()
    cleanupTemp()
  })

  it('a rule entry cleans its host and subdomains and is hidden from the list unless shown', async () => {
    for (const url of [
      'http://example.com/a',
      'http://video.example.net/v.mp4',
      'http://cdn.video.example.net/w.mp4',
      'http://example.net/keep',
      'http://example.org/keep'
    ]) {
      await visit(s, url)
    }
    await s.sw.evaluate(() => chrome.bookmarks.create({title: 'v', url: 'http://video.example.net/'}))
    const p = await openPopup(s)
    await onboard(p, 'notes')
    await addEntry(p, 'example.com')
    await clickText(p, '知道了')
    await clickText(p, '手动添加')
    await p.type('#url', 'https://video.example.net/x')
    await p.type('#title', 'Videos')
    await (await p.$$('[data-slot=radio-group-item]'))[2]?.click()
    await clickText(p, '保存')
    await waitText(p, '会立即删除这个网站（含所有子域名）的')
    await waitText(p, '1 个书签')
    await clickText(p, '确认保存')
    await waitText(p, '添加当前页')
    // Hidden by default: only the example.com bookmark is listed.
    expect(await listItems(p)).toEqual(['未未命名'])
    expect(await hasText(p, 'Videos')).toBe(false)
    expect(await historyUrls(s)).toEqual(['http://example.net/keep', 'http://example.org/keep'])
    expect(await s.sw.evaluate(async () => (await chrome.bookmarks.search({url: 'http://video.example.net/'})).length)).toBe(0)

    // Shown on request, with its badge.
    await p.click('button[aria-label="显示方式"]')
    await setSwitch(p, '显示规则条目', true)
    await waitText(p, 'Videos规则')

    // Grouped by site: each group is headed by its domain, blurred (with its
    // icon or initial) until clicked; hovering doesn't show it. The
    // address-bar check goes first: with it up the list has no room left.
    await clickText(p, '知道了')
    await p.waitForFunction(() => !document.body.textContent?.includes('请马上检查一下地址栏'))
    await setSwitch(p, '按网站分组', true)
    await waitText(p, 'video.example.net')
    const header = () =>
      p.evaluate(() => {
        const label = [...document.querySelectorAll('span')].find((el) => el.textContent === 'video.example.net')
        const wrapper = label?.parentElement
        if (!wrapper) return null
        // The avatar sits inside the same blurred wrapper as the domain.
        return {filter: getComputedStyle(wrapper).filter, avatarInside: wrapper.children.length > 1}
      })
    const blurred = await header()
    expect(blurred?.filter).toContain('blur')
    expect(blurred?.avatarInside).toBe(true)
    // This group's header, not the first one in the list.
    const toggle = await p.evaluateHandle(
      () => [...document.querySelectorAll('span')].find((el) => el.textContent === 'video.example.net')?.closest('button') ?? null
    )
    const button = toggle.asElement() as ElementHandle<Element>
    expect(await button.evaluate((el) => el.getAttribute('aria-label'))).toBe('显示域名')
    await button.hover()
    expect((await header())?.filter).toContain('blur')
    await button.click()
    // Waits out the filter transition.
    await p.waitForFunction(() => {
      const label = [...document.querySelectorAll('span')].find((el) => el.textContent === 'video.example.net')
      return label?.parentElement && getComputedStyle(label.parentElement).filter === 'none'
    })
    await p.close()

    // The view choice is kept (encrypted, in the vault).
    const q = await openPopup(s)
    expect(await submitUnlock(q, 'notes')).toBe(true)
    await waitText(q, 'video.example.net')
    await q.click('button[aria-label="显示方式"]')
    expect(await switchOn(q, '按网站分组')).toBe(true)
    await setSwitch(q, '按网站分组', false)
    await setSwitch(q, '显示规则条目', false)
    expect(await hasText(q, 'Videos')).toBe(false)
    await q.close()
    const {shelf, index} = await storageSnapshot(s)
    expect(JSON.stringify({shelf, index})).not.toContain('example')
  })

  it('cleans later visits to a rule entry’s host while locked', async () => {
    for (const url of ['http://a.video.example.net/x', 'http://example.org/still']) {
      await visit(s, url)
    }
    expect(await historyUrls(s)).toEqual(['http://example.net/keep', 'http://example.org/keep', 'http://example.org/still'])
  })

  it('a second bookmark on a protected site needs no notice; one can move to the current tab', async () => {
    const p = await openPopup(s)
    expect(await submitUnlock(p, 'notes')).toBe(true)
    await clickText(p, '手动添加')
    await p.type('#url', 'http://example.xyz/ch-1')
    await p.type('#title', 'Novel')
    await clickText(p, '保存')
    await clickText(p, '确认保存')
    await clickText(p, '知道了')

    // Same site: protects nothing new and deletes nothing, so it saves straight away.
    await clickText(p, '手动添加')
    await p.type('#url', 'http://example.xyz/other')
    await p.type('#title', 'Other')
    await clickText(p, '保存')
    await waitText(p, '添加当前页')
    expect(await hasText(p, '确认保存')).toBe(false)
    expect(await hasText(p, '请马上检查一下地址栏')).toBe(false)
    expect((await listItems(p)).filter((t) => /Novel|Other/.test(t))).toHaveLength(2)

    // Reading on: the current tab is a later chapter of the same site.
    await fakeCurrentTab(p, 'http://example.xyz/ch-2', 'Chapter 2')
    await clickText(p, '添加当前页')
    await waitText(p, '这个网站已经收藏过')
    await clickText(p, '把“Novel”更新到这个网址')
    await waitText(p, '添加当前页')
    expect((await listItems(p)).filter((t) => /Novel|Other|Chapter/.test(t))).toHaveLength(2)
    await clickRowButton(p, 'Novel', '编辑')
    await waitText(p, '编辑')
    expect(await p.$eval('#url', (el) => (el as HTMLInputElement).value)).toBe('http://example.xyz/ch-2')
    expect(await p.$eval('#title', (el) => (el as HTMLInputElement).value)).toBe('Novel')

    // Editing it on another page of the site offers that page's address.
    await clickText(p, '取消')
    await fakeCurrentTab(p, 'http://example.xyz/ch-3', 'Chapter 3')
    await clickRowButton(p, 'Novel', '编辑')
    await clickText(p, '使用当前网页的网址')
    expect(await p.$eval('#url', (el) => (el as HTMLInputElement).value)).toBe('http://example.xyz/ch-3')
    await clickText(p, '取消')
    await p.close()
  })

  it('deleting the last entry on a site warns, and can keep it as a rule instead', async () => {
    const p = await openPopup(s)
    expect(await submitUnlock(p, 'notes')).toBe(true)
    const warning = '删除后，这个网站或网址不再受保护'
    // Another bookmark still covers the site: no warning.
    await clickRowButton(p, 'Other', '编辑')
    await clickText(p, '删除')
    await waitText(p, '确认删除')
    expect(await hasText(p, warning)).toBe(false)
    await clickText(p, '确认删除')
    await waitText(p, '添加当前页')

    // The last one: warned, and kept as a rule it stays protected but leaves the list.
    const siteHashes = () => storageSnapshot(s).then((snap) => (snap.index as {site: string[]}).site.length)
    const before = await siteHashes()
    await clickRowButton(p, 'Novel', '编辑')
    await clickText(p, '删除')
    await waitText(p, warning)
    await clickText(p, '改为只作为规则保留')
    await waitText(p, '添加当前页')
    expect(await hasText(p, 'Novel')).toBe(false)
    expect(await siteHashes()).toBe(before)
    await p.close()
    await visit(s, 'http://example.xyz/later')
    expect(await historyUrls(s)).not.toContain('http://example.xyz/later')
  })

  it('the address-bar check can be turned off with "don’t show again", and back on in settings', async () => {
    const p = await openPopup(s)
    expect(await submitUnlock(p, 'notes')).toBe(true)
    await addEntry(p, 'example.info/one')
    await waitText(p, '请马上检查一下地址栏')
    await p.click('[role=status] [data-slot=checkbox]')
    await clickText(p, '知道了')
    // Saving the opt-out takes a moment (it re-encrypts the vault) before the notice goes.
    await p.waitForFunction(() => !document.body.textContent?.includes('请马上检查一下地址栏'))

    // Opted out: the next save that protects something new goes without it.
    await addEntry(p, 'example.biz/two', 'exact')
    expect(await hasText(p, '请马上检查一下地址栏')).toBe(false)

    // The second switch under "保存网址" brings it back.
    await openSettings(p)
    expect(await switchOn(p, '保存后提醒')).toBe(false)
    await setSwitch(p, '保存后提醒', true)
    await p.click('button[aria-label="返回"]')
    await addEntry(p, 'example.co/three', 'exact')
    await waitText(p, '请马上检查一下地址栏')
    await p.close()
  })
})
