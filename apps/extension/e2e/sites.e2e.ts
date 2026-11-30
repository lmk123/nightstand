import {afterAll, beforeAll, describe, expect, it} from 'vitest'
import {historyUrls, launchChrome, openPopup, storageSnapshot, visit, waitStorage, type ChromeSession} from './support/chrome'
import {hasChrome} from './support/env'
import {
  addBookmark,
  addSite,
  clearAndType,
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

// Settings → Protected sites: the rules. Other domains a site sends you to
// (the video CDN it plays from, the payment page it hands off to) are added
// there and cleaned like any protected site: existing history and bookmarks
// move into the vault when added, every later visit is deleted while locked.

describe.skipIf(!hasChrome)('protected sites (Chrome)', () => {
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

  it('adding a site cleans it and its subdomains, not their neighbours', async () => {
    for (const url of [
      'http://example.com/a',
      'http://video.example.net/v.mp4',
      'http://cdn.video.example.net/w.mp4',
      'http://example.net/keep',
      'http://pay.example.org/checkout?o=1',
      'http://example.org/keep'
    ]) {
      await visit(s, url)
    }
    await s.sw.evaluate(() => chrome.bookmarks.create({title: 'v', url: 'http://video.example.net/'}))
    const p = await openPopup(s)
    await onboard(p, 'notes')
    await clickText(p, '手动添加')
    await p.type('#url', 'example.com')
    await p.type('#title', 'Videos')
    await clickText(p, '保存')
    await clickText(p, '确认保存')
    // A save that protects something new asks for a look at the address bar.
    await waitText(p, '已保存。请马上检查一下地址栏')
    await waitText(p, '输入这个网站域名开头的几个字母')
    await p.click('button[title="知道了"]')
    expect(await hasText(p, '请马上检查一下地址栏')).toBe(false)

    await openSettings(p, '受保护的网站')
    await waitText(p, 'example.com')
    await clickText(p, '添加网站')
    // The FAQ explains where to find the hosts; going back keeps the form.
    await p.type('#rule', 'ftp://nope')
    await clickText(p, '受保护的网站是什么？')
    await waitText(p, '在地址栏打开 chrome://history')
    await clickText(p, '常见问题')
    expect(await p.$eval('#rule', (el) => (el as HTMLInputElement).value)).toBe('ftp://nope')
    await clickText(p, '保存')
    await waitText(p, '请输入以 http 或 https 开头的网址')
    await clearAndType(p, '#rule', 'video.example.net')
    await clickText(p, '保存')
    await waitText(p, '开始保护这个网站（含所有子域名）')
    await waitText(p, '1 个书签')
    await clickText(p, '确认保存')
    await waitText(p, '请马上检查一下地址栏')
    await p.click('button[title="知道了"]')
    await addSite(p, 'https://pay.example.org/checkout?o=1')
    await p.click('button[title="知道了"]')
    // Already covered by an active site: refused, naming it (this view shows domains).
    await clickText(p, '添加网站')
    await p.type('#rule', 'cdn.video.example.net')
    await clickText(p, '保存')
    await waitText(p, '已经受保护：包含在 video.example.net 里。')
    await clickText(p, '取消')
    const sites = await listItems(p)
    expect(sites.map((text) => text.slice(1).replace(/[^a-z.]+$/, ''))).toEqual(['pay.example.org', 'video.example.net', 'example.com'])

    // The main list shows titles only: the bookmark moved in from the browser and the saved one.
    await p.click('button[aria-label="返回"]')
    await p.click('button[aria-label="返回"]')
    await waitText(p, '添加当前页')
    expect((await listItems(p)).sort()).toEqual(['VVideos', 'Vv'])
    expect(await hasText(p, 'example')).toBe(false)
    await p.close()
    expect(await historyUrls(s)).toEqual(['http://example.net/keep', 'http://example.org/keep'])
    expect(await s.sw.evaluate(async () => (await chrome.bookmarks.search({url: 'http://video.example.net/'})).length)).toBe(0)
  })

  it('cleans later visits to them while locked', async () => {
    for (const url of ['http://a.video.example.net/x', 'http://pay.example.org/again', 'http://example.org/still']) {
      await visit(s, url)
    }
    expect(await historyUrls(s)).toEqual(['http://example.net/keep', 'http://example.org/keep', 'http://example.org/still'])
  })

  it('deleting a site says what goes with it, then stops protecting it', async () => {
    const p = await openPopup(s)
    expect(await submitUnlock(p, 'notes')).toBe(true)
    await openSettings(p, '受保护的网站')
    await waitText(p, 'video.example.net')
    const rows = await p.$$('ul li')
    const texts = await Promise.all(rows.map((r) => r.evaluate((el) => el.textContent ?? '')))
    const video = rows[texts.findIndex((t) => t.includes('video.example.net'))]!
    await (await video.$('button[aria-label="删除"]'))!.click()
    // The bookmark moved in from the browser, and the two pages it had.
    await waitText(p, '不再保护 video.example.net？只受它保护的 1 个书签和 2 条历史记录也会一起删除。')
    const before = ((await storageSnapshot(s)).index as {site: string[]}).site.length
    await clickText(p, '确认删除')
    await waitStorage(s, (snap) => (snap.index as {site: string[]}).site.length === before - 1)
    await p.waitForFunction(() => !document.body.textContent?.includes('video.example.net'))
    await p.click('button[aria-label="返回"]')
    await p.click('button[aria-label="返回"]')
    await waitText(p, '添加当前页')
    expect(await listItems(p)).toEqual(['VVideos'])
    await p.close()
    await visit(s, 'http://video.example.net/free')
    expect(await historyUrls(s)).toContain('http://video.example.net/free')
  })

  it('the address-bar check can be turned off with "don’t show again", and back on in settings', async () => {
    const p = await openPopup(s)
    expect(await submitUnlock(p, 'notes')).toBe(true)
    await addBookmark(p, 'example.info/one')
    await waitText(p, '请马上检查一下地址栏')
    await p.click('[role=status] [data-slot=checkbox]')
    await clickText(p, '知道了')
    // Saving the opt-out takes a moment (it re-encrypts the vault) before the notice goes.
    await p.waitForFunction(() => !document.body.textContent?.includes('请马上检查一下地址栏'))

    // Opted out: the next save that protects something new goes without it.
    await addBookmark(p, 'example.biz/two', 'exact')
    expect(await hasText(p, '请马上检查一下地址栏')).toBe(false)

    // The second switch under "保存网址" brings it back.
    await openSettings(p)
    expect(await switchOn(p, '保存后提醒')).toBe(false)
    await setSwitch(p, '保存后提醒', true)
    await p.click('button[aria-label="返回"]')
    await addBookmark(p, 'example.edu/three', 'exact')
    await waitText(p, '请马上检查一下地址栏')
    await p.close()
  })
})
