import {readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import type {Page, Protocol} from 'puppeteer-core'
import {afterAll, beforeAll, describe, expect, it} from 'vitest'
import {
  historyUrls,
  launchChrome,
  openPopup,
  pageScriptRegistered,
  turnCoverOn,
  waitPageScript,
  waitStorage,
  type ChromeSession
} from './support/chrome'
import {DIST_CHROMIUM, hasChrome} from './support/env'
import {
  addBookmark,
  clickText,
  hasText,
  listItems,
  onboard,
  openSettings,
  setSwitch,
  showTab,
  switchOn,
  sleep,
  submitUnlock,
  waitText
} from './support/popup'
import {startTestServer} from './support/server'
import {cleanupTemp, patchedCopy} from './support/temp'

/** The page script's cover: a modal dialog it appends to the root element (page dialogs live in the body). */
const COVER = ':root > dialog:modal'

/** Whether the page script's cover is up. */
function covered(page: Page): Promise<boolean> {
  return page.evaluate((selector) => document.querySelector(selector) !== null, COVER)
}

async function waitCovered(page: Page, expected: boolean, timeout = 5000): Promise<void> {
  await page.waitForFunction(
    (selector, expected) => (document.querySelector(selector) !== null) === expected,
    {timeout},
    COVER,
    expected
  )
}

/** The page is not held invisible (the page script hides everything until it has decided). */
function painted(page: Page): Promise<boolean> {
  return page.evaluate(() => getComputedStyle(document.documentElement).opacity === '1')
}

async function muted(s: ChromeSession, url: string): Promise<boolean | undefined> {
  // Give the background a moment: mute/unmute follow tab events and messages.
  await sleep(300)
  return s.sw.evaluate(async (url) => (await chrome.tabs.query({url}))[0]?.mutedInfo?.muted, url)
}

/** Dispatches a pointer-leaving event at the page's window, as the browser would (no related target). */
async function fire(page: Page, type: 'mouseout' | 'dragleave', init: MouseEventInit): Promise<void> {
  await page.evaluate(
    (type, init) => {
      const Event = type === 'dragleave' ? DragEvent : MouseEvent
      document.body.dispatchEvent(new Event(type, {bubbles: true, relatedTarget: null, ...init}))
    },
    type,
    init
  )
}

/** The test server's title for a page: its Host header, path and query. */
function serverTitle(url: string): string {
  const {host, pathname, search} = new URL(url)
  return host + pathname + search
}

/** The Show button sits in the middle of the cover (inside a closed shadow root). */
async function clickShow(page: Page): Promise<void> {
  const {w, h} = await page.evaluate(() => ({w: innerWidth, h: innerHeight}))
  await page.mouse.click(w / 2, h / 2)
}

/**
 * The cover's button, read through CDP because it sits in a closed shadow
 * root: its tooltip and the fill colours its icon draws (none until the icon
 * has loaded).
 */
async function coverButton(page: Page): Promise<{title: string | null; fills: string[]}> {
  const cdp = await page.createCDPSession()
  try {
    const {root} = await cdp.send('DOM.getDocument', {depth: -1, pierce: true})
    const attribute = (node: Protocol.DOM.Node, name: string) => {
      const list = node.attributes ?? []
      const i = list.findIndex((value, index) => index % 2 === 0 && value === name)
      return i === -1 ? null : (list[i + 1] ?? null)
    }
    const children = (node: Protocol.DOM.Node) => [...(node.shadowRoots ?? []), ...(node.children ?? [])]
    const find = (node: Protocol.DOM.Node, test: (n: Protocol.DOM.Node) => boolean): Protocol.DOM.Node[] =>
      [...(test(node) ? [node] : []), ...children(node).flatMap((child) => find(child, test))]
    // The cover is the dialog under the root element; page dialogs live in the body.
    const html = find(root, (n) => n.nodeName === 'HTML')[0]
    const cover = html?.children?.find((n) => n.nodeName === 'DIALOG')
    const button = cover && find(cover, (n) => n.nodeName === 'BUTTON')[0]
    if (!button) return {title: null, fills: []}
    const fills = find(button, (n) => n.nodeName === 'rect' || n.nodeName === 'path')
      .map((n) => attribute(n, 'fill'))
      .filter((fill) => fill !== null)
    return {title: attribute(button, 'title'), fills}
  } finally {
    await cdp.detach()
  }
}

/** Waits until the cover's icon draws this colour. */
async function waitIconFill(page: Page, fill: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (!(await coverButton(page)).fills.includes(fill)) {
    if (Date.now() > deadline) throw new Error(`cover icon never drew ${fill}: ${JSON.stringify(await coverButton(page))}`)
    await sleep(100)
  }
}

/** A colour only the "nightstand" icon uses, and one only "book" uses. */
const NIGHTSTAND_FILL = '#4f7264'
const BOOK_FILL = '#3f5f8a'

/**
 * The build as shipped, without `grantPageAccess`: the all-sites permission
 * is optional, so nothing grants it at install. Every other suite runs a
 * copy that holds it, and couldn't tell if it became required again. The
 * prompt itself and `onAdded` / `onRemoved` are left to manual acceptance.
 */
describe.skipIf(!hasChrome)('site access is optional in the shipped build (Chrome)', () => {
  let s: ChromeSession

  beforeAll(async () => {
    s = await launchChrome({extension: patchedCopy(DIST_CHROMIUM, {onlyLocale: 'zh_CN'})})
  })
  afterAll(async () => {
    await s?.browser.close()
    cleanupTemp()
  })

  it('holds no site access at install and declares the page script nowhere in the manifest', async () => {
    const {manifest, access, origins} = await s.sw.evaluate(async () => ({
      manifest: chrome.runtime.getManifest() as unknown as Record<string, unknown>,
      access: await chrome.permissions.contains({origins: ['http://*/*', 'https://*/*']}),
      origins: (await chrome.permissions.getAll()).origins ?? []
    }))
    expect(manifest.content_scripts).toBeUndefined()
    expect(manifest.host_permissions).toBeUndefined()
    expect(manifest.optional_host_permissions).toEqual(['http://*/*', 'https://*/*'])
    expect(access).toBe(false)
    expect(origins).toEqual([])
    expect(await pageScriptRegistered(s)).toBe(false)
  })

  it('turns covering back off when it is on without the permission, and registers nothing', async () => {
    await s.sw.evaluate(() => chrome.storage.local.set({prefs: {cover: true, mute: true, idleMinutes: 1}}))
    await waitStorage(s, (snapshot) => (snapshot.prefs as {cover?: unknown} | undefined)?.cover === false)
    expect(await pageScriptRegistered(s)).toBe(false)
  })

  it('explains the first request, and a tick without access never keeps the explanation away', async () => {
    const toggle = 'button[aria-label="增强模式"]:not([disabled])'
    const sheet = '[role="alertdialog"]'
    let p = await openPopup(s)
    await onboard(p, 'notes')
    await p.close()

    // Ticked, then the popup closed without turning on (as a click outside does):
    // the tick is stored, as it must be before Chrome's prompt closes the popup.
    p = await openPopup(s)
    expect(await submitUnlock(p, 'notes')).toBe(true)
    const shelfBefore = JSON.stringify((await waitStorage(s, () => true)).shelf)
    await p.click(toggle)
    await p.waitForSelector(sheet)
    await p.click(`${sheet} [data-slot=checkbox]`)
    await waitStorage(s, (snapshot) => JSON.stringify(snapshot.shelf) !== shelfBefore)
    await p.close()

    // Still no access: the explanation comes back, and the stale tick is cleared.
    p = await openPopup(s)
    expect(await submitUnlock(p, 'notes')).toBe(true)
    await p.click(toggle)
    await p.waitForSelector(sheet)
    await clickText(p, '取消')
    await p.waitForSelector(sheet, {hidden: true})
    await openSettings(p)
    // Locked on while there is no access: the sheet would come back anyway.
    expect(await switchOn(p, '开启前提醒')).toBe(true)
    expect(await hasText(p, '浏览器授权之前')).toBe(true)
    // The settings switch says the browser will ask, while it hasn't been granted.
    expect(await hasText(p, '询问时这个窗口可能会关闭')).toBe(true)
    await p.close()
  })
})

/**
 * Covering is off until the user turns it on (it needs the optional
 * all-sites permission, which the test build holds from the start). Until
 * then no page script runs anywhere, and protected pages open as they are,
 * history cleaning aside.
 */
describe.skipIf(!hasChrome)('covering is off by default (Chrome)', () => {
  let s: ChromeSession
  let server: Awaited<ReturnType<typeof startTestServer>>

  beforeAll(async () => {
    server = await startTestServer()
    s = await launchChrome({serverPort: server.port})
    const p = await openPopup(s)
    await onboard(p, 'notes')
    await addBookmark(p, 'example.com')
    await p.close()
  })
  afterAll(async () => {
    await s?.browser.close()
    await server?.close()
    cleanupTemp()
  })

  it('runs no page script and leaves protected pages uncovered and unmuted, while still cleaning their history', async () => {
    expect(await pageScriptRegistered(s)).toBe(false)
    const page = await s.browser.newPage()
    await page.goto('http://example.com/default-off')
    await sleep(300)
    expect(await covered(page)).toBe(false)
    expect(await painted(page)).toBe(true)
    expect(await page.title()).toBe(serverTitle('http://example.com/default-off'))
    expect(await muted(s, 'http://example.com/default-off')).toBe(false)
    await page.close()
    expect((await historyUrls(s)).filter((url) => url.includes('example.com'))).toEqual([])
  })

  it('turns on and off from the settings switch, which the background keeps in step', async () => {
    // An exact address on a secure-context host: a page of the same site
    // moves onto it by the history API, and the page script matches it
    // itself (on plain http it asks the background, which still knows the
    // frame by its address from before the move).
    const origin = `http://localhost:${server.port}`
    const p = await openPopup(s)
    await submitUnlock(p, 'notes')
    await addBookmark(p, `localhost:${server.port}/secret`, 'exact')
    // Loaded while covering is off: the page script is injected when it turns on.
    const tab = await s.browser.newPage()
    await tab.goto(`${origin}/before`)

    // The test build holds the permission already, so the request answers at once.
    await p.bringToFront()
    await openSettings(p)
    await setSwitch(p, '先遮住页面', true)
    await waitPageScript(s, true)
    await waitStorage(s, (snapshot) => (snapshot.prefs as {cover?: unknown} | undefined)?.cover === true)

    // That page moves onto the protected address without loading: covered.
    await tab.bringToFront()
    await tab.evaluate(() => history.pushState(null, '', '/secret'))
    await waitCovered(tab, true)
    expect(await muted(s, `${origin}/secret`)).toBe(true)
    // So is a page loaded now, which gets the page script from the registration.
    await tab.goto(`${origin}/after`)
    await tab.evaluate(() => history.pushState(null, '', '/secret'))
    await waitCovered(tab, true)
    expect(await muted(s, `${origin}/secret`)).toBe(true)
    await tab.close()

    // The background turns it off (as when the permission is withdrawn): the switch follows.
    await p.bringToFront()
    await s.sw.evaluate(async () => {
      const {prefs} = await chrome.storage.local.get('prefs')
      await chrome.storage.local.set({prefs: {...(prefs as object), cover: false}})
    })
    await p.waitForFunction(
      () =>
        [...document.querySelectorAll('label')]
          .find((row) => row.textContent?.includes('先遮住页面'))
          ?.querySelector('[data-slot=switch]')
          ?.getAttribute('aria-checked') === 'false'
    )
    await waitPageScript(s, false)

    // On and off again from the switch: the page script stops being injected.
    await setSwitch(p, '先遮住页面', true)
    await waitPageScript(s, true)
    await setSwitch(p, '先遮住页面', false)
    await waitPageScript(s, false)
    const page = await s.browser.newPage()
    await page.goto('http://example.com/turned-off')
    await sleep(300)
    expect(await covered(page)).toBe(false)
    expect(await muted(s, 'http://example.com/turned-off')).toBe(false)
    await page.close()
    await p.close()
  })

  it('turns on and off from the vault list header toggle, never shown while locked', async () => {
    // Not disabled: it is until the preferences are read, and a click then would be lost.
    const toggle = 'button[aria-label="增强模式"]:not([disabled])'
    const pressed = (p: Page, on: boolean) =>
      p.waitForFunction((toggle, on) => document.querySelector(toggle)?.getAttribute('aria-pressed') === String(on), {}, toggle, on)
    const stored = (on: boolean) => waitStorage(s, (snapshot) => (snapshot.prefs as {cover?: unknown} | undefined)?.cover === on)

    // Not on the Quick Links screen: anyone there could turn it off and uncover open tabs.
    let p = await openPopup(s)
    await waitText(p, '快捷链接')
    expect(await p.$('button[aria-label="增强模式"]')).toBe(null)

    // On the vault list, turning on explains it first: cancelling leaves it off.
    const sheet = '[role="alertdialog"]'
    expect(await submitUnlock(p, 'notes')).toBe(true)
    await pressed(p, false)
    await p.click(toggle)
    await p.waitForSelector(sheet)
    await clickText(p, '取消')
    await p.waitForSelector(sheet, {hidden: true})
    await pressed(p, false)
    // While it is open the list behind is inert (Tab can't reach it), and Escape cancels.
    await p.click(toggle)
    await p.waitForSelector(sheet)
    expect(await p.$('[inert] input')).not.toBe(null)
    await p.keyboard.press('Escape')
    await p.waitForSelector(sheet, {hidden: true})
    expect(await p.$('[inert]')).toBe(null)
    await pressed(p, false)
    // Focus goes back to the toggle that opened it, not the body.
    await p.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '增强模式')

    // A real click on "Turn on": the request needs a user gesture.
    await p.click(toggle)
    await p.waitForSelector(sheet)
    await clickText(p, '开启')
    await pressed(p, true)
    await stored(true)
    await waitPageScript(s, true)
    // Turning off never asks.
    await p.click(toggle)
    await pressed(p, false)
    await stored(false)
    await waitPageScript(s, false)
    expect(await p.$(sheet)).toBe(null)

    // "Don't show again" sticks across popups (it lives in the vault). With
    // access already granted it is written on "Turn on", not on the tick:
    // ticking and then cancelling or leaving writes nothing.
    const shelf = async () => JSON.stringify((await waitStorage(s, () => true)).shelf)
    const shelfBefore = await shelf()
    await p.click(toggle)
    await p.waitForSelector(sheet)
    await p.click(`${sheet} [data-slot=checkbox]`)
    await clickText(p, '取消')
    await p.waitForSelector(sheet, {hidden: true})
    await sleep(300)
    expect(await shelf()).toBe(shelfBefore)
    await p.click(toggle)
    await p.waitForSelector(sheet)
    await p.click(`${sheet} [data-slot=checkbox]`)
    await clickText(p, '开启')
    await waitStorage(s, (snapshot) => JSON.stringify(snapshot.shelf) !== shelfBefore)
    await pressed(p, true)
    await waitPageScript(s, true)
    await p.click(toggle)
    await pressed(p, false)
    await p.close()
    p = await openPopup(s)
    expect(await submitUnlock(p, 'notes')).toBe(true)
    await pressed(p, false)
    await p.click(toggle)
    await pressed(p, true)
    expect(await p.$(sheet)).toBe(null)
    await waitPageScript(s, true)

    // The settings switch shows the same setting, and the reminder can be turned back on there.
    await openSettings(p)
    expect(await switchOn(p, '先遮住页面')).toBe(true)
    expect(await switchOn(p, '开启前提醒')).toBe(false)
    await setSwitch(p, '开启前提醒', true)
    await setSwitch(p, '先遮住页面', false)
    await waitPageScript(s, false)
    await p.click('button[aria-label="返回"]')
    await pressed(p, false)
    await p.click(toggle)
    await p.waitForSelector(sheet)
    await clickText(p, '取消')
    await pressed(p, false)
    await p.close()
  })

  it('covers protected pages already open when covering is turned on, with one copy per page', async () => {
    const url = 'http://example.com/open-before'
    const pageTitle = serverTitle(url)
    const page = await s.browser.newPage()
    await page.goto(url)
    const plain = await s.browser.newPage()
    await plain.goto('http://example.org/open-before')
    await sleep(300)
    expect(await covered(page)).toBe(false)

    await turnCoverOn(s)
    await waitCovered(page, true)
    expect(await page.title()).toBe('新标签页')
    expect(await muted(s, url)).toBe(true)
    await sleep(300)
    expect(await covered(plain)).toBe(false)
    expect(await painted(plain)).toBe(true)

    // Shown, then switched away from: covered again, like any protected page.
    await page.bringToFront()
    await clickShow(page)
    await waitCovered(page, false)
    await plain.bringToFront()
    await waitCovered(page, true)

    // Off and on again: the copy already there covers again, and no second one starts.
    await turnCoverOff(s)
    await waitCovered(page, false)
    await turnCoverOn(s)
    await waitCovered(page, true)
    await sleep(300)
    expect(await dialogs(page)).toBe(1)
    await page.bringToFront()
    await clickShow(page)
    await waitCovered(page, false)
    expect(await page.title()).toBe(pageTitle)
    await plain.bringToFront()
    await waitCovered(page, true)

    // Injected again while covered: nothing changes.
    await inject(s, url)
    await sleep(300)
    expect(await covered(page)).toBe(true)
    expect(await page.title()).toBe('新标签页')
    expect(await painted(page)).toBe(true)
    expect(await dialogs(page)).toBe(1)
    await page.bringToFront()
    await clickShow(page)
    await waitCovered(page, false)
    expect(await page.title()).toBe(pageTitle)
    await plain.close()
    await page.close()
  })

  it('takes over the cover, hold and masked title a copy cut off by an update left behind', async () => {
    // The cover's inline style, from a page covered for real.
    await turnCoverOn(s)
    const sample = await s.browser.newPage()
    await sample.goto('http://example.com/style-sample')
    await waitCovered(sample, true)
    const style = await sample.evaluate(() => document.querySelector(':root > dialog')!.getAttribute('style')!)
    await sample.close()

    await turnCoverOff(s)
    const url = 'http://example.com/takeover'
    const pageTitle = serverTitle(url)
    const page = await s.browser.newPage()
    await page.goto(url)
    // What such a copy leaves (Firefox destroys it on an update): its cover,
    // with the page's own title on it, its hold, and its neutral title, worded
    // by another build or browser language.
    await page.evaluate((style) => {
      const left = document.createElement('dialog')
      left.setAttribute('style', style)
      left.setAttribute('data-title', document.title)
      const hold = document.createElement('style')
      hold.textContent = 'html{opacity:0!important}'
      document.documentElement.append(hold, left)
      left.showModal()
      document.title = 'OLD'
    }, style)
    const plain = await s.browser.newPage()
    await plain.goto('http://example.org/takeover')

    await turnCoverOn(s)
    await page.waitForFunction(() => document.title === '新标签页')
    expect(await covered(page)).toBe(true)
    expect(await dialogs(page)).toBe(1)
    expect(await painted(page)).toBe(true)
    await page.bringToFront()
    await clickShow(page)
    await waitCovered(page, false)
    expect(await page.title()).toBe(pageTitle)
    expect(await dialogs(page)).toBe(0)
    await plain.close()
    await page.close()
  })

  it('covers a protected page that comes back from the back/forward cache, loaded while covering was off', async () => {
    await turnCoverOff(s)
    const url = 'http://example.com/bfcache'
    const page = await s.browser.newPage()
    await page.goto(url)
    await page.evaluate(() => Object.assign(window, {kept: true}))
    await page.goto('http://example.org/bfcache-next')
    await turnCoverOn(s)
    await page.goBack()
    // The same document, not loaded again (no registration reached it).
    expect(await page.evaluate(() => (window as unknown as {kept?: boolean}).kept)).toBe(true)
    await waitCovered(page, true)
    expect(await muted(s, url)).toBe(true)
    await page.close()
  })

  it('starts no copy beside a cover from 0.3.0 or before, whose copy still runs on Chromium after an update', async () => {
    await turnCoverOn(s)
    const sample = await s.browser.newPage()
    await sample.goto('http://example.com/style-sample')
    await waitCovered(sample, true)
    const style = await sample.evaluate(() => document.querySelector(':root > dialog')!.getAttribute('style')!)
    await sample.close()

    await turnCoverOff(s)
    const url = 'http://example.com/legacy'
    const page = await s.browser.newPage()
    await page.goto(url)
    // Such a cover has no page title on it.
    await page.evaluate((style) => {
      const left = document.createElement('dialog')
      left.setAttribute('style', style)
      document.documentElement.append(left)
      left.showModal()
    }, style)
    await turnCoverOn(s)
    await sleep(500)
    expect(await dialogs(page)).toBe(1)
    expect(await page.title()).toBe(serverTitle(url))
    expect(await muted(s, url)).toBe(false)
    // A new document starts afresh.
    await page.reload()
    await waitCovered(page, true)
    expect(await dialogs(page)).toBe(1)
    await page.close()
  })
})

/**
 * A real update: the same unpacked build installed again under a new version
 * (`onInstalled` with reason "update"). On Chromium the new build's page
 * script runs on another global than the old one's, which is cut off from
 * the extension but still runs.
 */
describe.skipIf(!hasChrome)('covering across an extension update (Chrome)', () => {
  let s: ChromeSession
  let server: Awaited<ReturnType<typeof startTestServer>>
  let dir: string

  beforeAll(async () => {
    server = await startTestServer()
    dir = patchedCopy(DIST_CHROMIUM, {onlyLocale: 'zh_CN', grantPageAccess: true, manifest: (m) => (m.version = '0.3.0')})
    s = await launchChrome({serverPort: server.port, extension: dir})
    const p = await openPopup(s)
    await onboard(p, 'notes')
    await addBookmark(p, 'example.com')
    await p.close()
    await turnCoverOn(s)
  })
  afterAll(async () => {
    await s?.browser.close()
    await server?.close()
    cleanupTemp()
  })

  /** Installs the build again as `version` and switches `s.sw` to the new worker. */
  async function update(version: string): Promise<void> {
    const file = join(dir, 'manifest.json')
    const manifest = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    manifest.version = version
    writeFileSync(file, JSON.stringify(manifest))
    const before = new Set(s.browser.targets())
    await s.browser.installExtension(dir)
    const target = await s.browser.waitForTarget(
      (t) => !before.has(t) && t.type() === 'service_worker' && t.url().startsWith('chrome-extension://')
    )
    s.sw = (await target.worker())!
    await waitPageScript(s, true)
    // The injection into open tabs isn't awaited by the background.
    await sleep(1000)
  }

  it('leaves open pages to the copies already there after an update from 0.3.0, then hands them over on the next', async () => {
    const url = 'http://example.com/updated'
    const pageTitle = serverTitle(url)
    const page = await s.browser.newPage()
    await page.goto(url)
    await waitCovered(page, true)
    const plain = await s.browser.newPage()
    await plain.goto(`http://localhost:${server.port}/updated-plain`)
    await sleep(300)

    // From 0.3.0: nothing is injected; the old copy keeps the page covered.
    await update('0.4.0')
    expect(await responsive(page)).toBe(true)
    expect(await scriptGlobals(page)).toBe(1)
    expect(await covered(page)).toBe(true)
    expect(await dialogs(page)).toBe(1)

    // From 0.4.0: the new copy takes over from the old one, which steps back.
    await update('0.4.1')
    expect(await responsive(page)).toBe(true)
    expect(await scriptGlobals(page)).toBe(2)
    expect(await covered(page)).toBe(true)
    expect(await dialogs(page)).toBe(1)
    expect(await page.title()).toBe('新标签页')
    expect(await muted(s, url)).toBe(true)
    // The new copy can read the list: a page that isn't protected stays as it is.
    expect(await responsive(plain)).toBe(true)
    expect(await covered(plain)).toBe(false)
    expect(await painted(plain)).toBe(true)

    // Shown, then switched away from: covered again by the new copy alone.
    await page.bringToFront()
    await clickShow(page)
    await waitCovered(page, false)
    expect(await page.title()).toBe(pageTitle)
    expect(await muted(s, url)).toBe(false)
    await plain.bringToFront()
    await waitCovered(page, true)
    expect(await dialogs(page)).toBe(1)
    expect(await responsive(page)).toBe(true)
    await plain.close()
    await page.close()
  })
})

/** Injects the page script into the tab at `url`, as the background does. */
async function inject(s: ChromeSession, url: string): Promise<void> {
  await s.sw.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({url})
    if (tab?.id === undefined) throw new Error(`no tab at ${url}`)
    await chrome.scripting.executeScript({target: {tabId: tab.id}, files: ['scripts/cover.js'], injectImmediately: true})
  }, url)
}

/** Every dialog on the root element: the page script's covers (page dialogs live in the body). */
function dialogs(page: Page): Promise<number> {
  return page.evaluate(() => document.querySelectorAll(':root > dialog').length)
}

/** The page still runs script: two covers raising over each other would hang it. */
async function responsive(page: Page): Promise<boolean> {
  return Promise.race([page.evaluate(() => true), sleep(3000).then(() => false)])
}

/** How many globals the extension's content scripts have in the page (one per build since it loaded). */
async function scriptGlobals(page: Page): Promise<number> {
  const cdp = await page.createCDPSession()
  const names: string[] = []
  cdp.on('Runtime.executionContextCreated', ({context}) => {
    const aux = context.auxData as {type?: string} | undefined
    if (aux?.type === 'isolated' && !context.name.startsWith('__puppeteer')) names.push(context.name)
  })
  await cdp.send('Runtime.enable')
  await sleep(200)
  await cdp.detach()
  return names.length
}

/** Turns covering off and waits for the page script to be unregistered. */
async function turnCoverOff(s: ChromeSession): Promise<void> {
  await s.sw.evaluate(async () => {
    const stored = (await chrome.storage.local.get('prefs')).prefs as Record<string, unknown> | undefined
    await chrome.storage.local.set({prefs: {...stored, cover: false}})
  })
  await waitPageScript(s, false)
}

describe.skipIf(!hasChrome)('covering and muting protected pages (Chrome)', () => {
  let s: ChromeSession
  let server: Awaited<ReturnType<typeof startTestServer>>

  beforeAll(async () => {
    server = await startTestServer()
    s = await launchChrome({serverPort: server.port})
    const p = await openPopup(s)
    await onboard(p, 'notes')
    await addBookmark(p, 'example.com')
    await p.close()
    await turnCoverOn(s)
  })
  afterAll(async () => {
    await s?.browser.close()
    await server?.close()
    cleanupTemp()
  })

  it('opens a protected page covered, muted and with a neutral title', async () => {
    const page = await s.browser.newPage()
    await page.goto('http://www.example.com/a')
    await waitCovered(page, true)
    expect(await page.title()).toBe('新标签页')
    expect(await painted(page)).toBe(true)
    expect(await muted(s, 'http://www.example.com/a')).toBe(true)
    await page.close()
  })

  it('also matches on secure pages, where the page script hashes by itself', async () => {
    const p = await openPopup(s)
    await submitUnlock(p, 'notes')
    await addBookmark(p, 'localhost')
    await p.close()
    const page = await s.browser.newPage()
    await page.goto(`http://localhost:${server.port}/secure`)
    expect(await page.evaluate(() => isSecureContext)).toBe(true)
    await waitCovered(page, true)
    expect(await page.title()).toBe('新标签页')
    await page.close()
  })

  it('leaves other sites alone, look-alikes included', async () => {
    for (const url of ['http://example.org/b', 'http://evil-example.com/c']) {
      const page = await s.browser.newPage()
      await page.goto(url)
      await sleep(300)
      expect(await covered(page)).toBe(false)
      expect(await painted(page)).toBe(true)
      expect(await page.title()).toBe(serverTitle(url))
      expect(await muted(s, url)).toBe(false)
      await page.close()
    }
  })

  it('shows the page and its sound on click, and stays shown along links on protected pages', async () => {
    const page = await s.browser.newPage()
    await page.goto('http://example.com/a')
    await waitCovered(page, true)
    await clickShow(page)
    await waitCovered(page, false)
    expect(await page.title()).toBe(serverTitle('http://example.com/a'))
    expect(await muted(s, 'http://example.com/a')).toBe(false)

    await page.goto('http://sub.example.com/next')
    await sleep(300)
    expect(await covered(page)).toBe(false)
    expect(await page.title()).toBe(serverTitle('http://sub.example.com/next'))
    expect(await muted(s, 'http://sub.example.com/next')).toBe(false)

    // Leaving protected pages and coming back starts covered again.
    await page.goto('http://example.org/elsewhere')
    await page.goto('http://example.com/back')
    await waitCovered(page, true)
    expect(await muted(s, 'http://example.com/back')).toBe(true)
    await page.close()
  })

  it('covers and mutes again when the tab is switched away from', async () => {
    const page = await s.browser.newPage()
    await page.goto('http://example.com/switch')
    await waitCovered(page, true)
    await clickShow(page)
    await waitCovered(page, false)

    const other = await s.browser.newPage()
    await other.goto('http://example.org/other')
    await page.bringToFront()
    await waitCovered(page, true)
    expect(await muted(s, 'http://example.com/switch')).toBe(true)
    await other.close()
    await page.close()
  })

  it('covers and mutes again when the mouse leaves the page, before the tab can be hidden', async () => {
    const page = await s.browser.newPage()
    const url = 'http://example.com/leave'
    await page.goto(url)
    await waitCovered(page, true)
    await clickShow(page)
    await waitCovered(page, false)
    const {w, h} = await page.evaluate(() => ({w: innerWidth, h: innerHeight}))

    // A drag past the edge and back (selecting text) is not leaving.
    await page.mouse.move(w / 2, h / 2)
    await page.mouse.down()
    await page.mouse.move(w / 2, -5)
    await page.mouse.move(w / 2, h / 2)
    await page.mouse.up()
    // Nor is a click on the page's very edge (a window that touches the
    // screen's edge: its scrollbar, a full-screen player's controls).
    await page.mouse.click(w - 1, h / 2)
    await page.mouse.click(w / 2, 0)
    await page.mouse.click(0, h - 1)
    // Nor is the pointer going over a menu or bubble on top of the page (the
    // browser says the mouse left, but it is still within the page), or out
    // with a button held (the release decides).
    await fire(page, 'mouseout', {clientX: 40, clientY: 40})
    await fire(page, 'dragleave', {clientX: 40, clientY: 40})
    await fire(page, 'mouseout', {clientX: w / 2, clientY: -5, buttons: 1})
    await sleep(300)
    expect(await covered(page)).toBe(false)
    expect(await muted(s, url)).toBe(false)

    // Towards the tab strip.
    await page.mouse.move(w / 2, -5)
    await waitCovered(page, true)
    expect(await page.title()).toBe('新标签页')
    expect(await muted(s, url)).toBe(true)

    // A drag released outside the page: no mouseout comes.
    await clickShow(page)
    await waitCovered(page, false)
    await page.mouse.move(w / 2, h / 2)
    await page.mouse.down()
    await page.mouse.move(w / 2, -5)
    await page.mouse.up()
    await waitCovered(page, true)

    // A dragged link or file leaving the window.
    await clickShow(page)
    await waitCovered(page, false)
    await fire(page, 'dragleave', {clientX: 0, clientY: 0})
    await waitCovered(page, true)

    // Zoomed in by pinching: the edge is the visual viewport's, inside the
    // layout viewport that client coordinates are relative to.
    await clickShow(page)
    await waitCovered(page, false)
    const cdp = await page.createCDPSession()
    await cdp.send('Input.synthesizePinchGesture', {x: w * 0.75, y: h * 0.75, scaleFactor: 2, gestureSourceType: 'touch'})
    const view = await page.evaluate(() => {
      const {offsetLeft: x, offsetTop: y, width: w} = visualViewport ?? {offsetLeft: 0, offsetTop: 0, width: 0}
      return {x, y, w}
    })
    expect(view.y).toBeGreaterThan(10)
    await fire(page, 'mouseout', {clientX: view.x + view.w / 2, clientY: view.y + 10})
    await sleep(300)
    expect(await covered(page)).toBe(false)
    await fire(page, 'mouseout', {clientX: view.x + view.w / 2, clientY: view.y - 2})
    await waitCovered(page, true)
    await page.close()
  })

  it('covers and mutes again when the browser window loses focus', async () => {
    const page = await s.browser.newPage()
    await page.goto('http://example.com/focus')
    await waitCovered(page, true)
    await clickShow(page)
    await waitCovered(page, false)
    // Same event Chrome fires when another application takes focus.
    await s.sw.evaluate(() => {
      ;(chrome.windows.onFocusChanged as unknown as {dispatch: (id: number) => void}).dispatch(chrome.windows.WINDOW_ID_NONE)
    })
    await waitCovered(page, true)
    expect(await page.title()).toBe('新标签页')
    expect(await muted(s, 'http://example.com/focus')).toBe(true)
    await page.close()
  })

  it('follows the settings: turning mute off unmutes, and muting goes with the cover', async () => {
    const page = await s.browser.newPage()
    await page.goto('http://example.com/mute-off')
    await waitCovered(page, true)
    expect(await muted(s, 'http://example.com/mute-off')).toBe(true)
    await s.sw.evaluate(() => chrome.storage.local.set({prefs: {cover: true, mute: false}}))
    expect(await muted(s, 'http://example.com/mute-off')).toBe(false)
    expect(await covered(page)).toBe(true)
    // Muting back on: a page still covered is muted again at once.
    await s.sw.evaluate(() => chrome.storage.local.set({prefs: {cover: true, mute: true}}))
    expect(await muted(s, 'http://example.com/mute-off')).toBe(true)
    await page.close()

    const open = await s.browser.newPage()
    await open.goto('http://example.com/cover-off')
    await waitCovered(open, true)
    expect(await muted(s, 'http://example.com/cover-off')).toBe(true)

    // Covering off: an open page is uncovered and unmuted at once (it would
    // never be shown, so its mute would never end), and new pages neither.
    await s.sw.evaluate(() => chrome.storage.local.set({prefs: {cover: false, mute: true}}))
    await waitCovered(open, false)
    expect(await open.title()).toBe(serverTitle('http://example.com/cover-off'))
    expect(await muted(s, 'http://example.com/cover-off')).toBe(false)
    // And the page script is no longer injected anywhere.
    await waitPageScript(s, false)

    const plain = await s.browser.newPage()
    await plain.goto('http://example.com/uncovered')
    await sleep(300)
    expect(await covered(plain)).toBe(false)
    expect(await muted(s, 'http://example.com/uncovered')).toBe(false)

    await turnCoverOn(s, {mute: true})
    await open.close()
    await plain.close()
  })

  it('uncovers and unmutes an open page as soon as its site is no longer protected', async () => {
    const page = await s.browser.newPage()
    await page.goto('http://example.com/removed')
    await waitCovered(page, true)
    expect(await muted(s, 'http://example.com/removed')).toBe(true)

    // Same storage change as removing the last entry (the table goes away).
    const index = await s.sw.evaluate(async () => {
      const {index} = await chrome.storage.local.get('index')
      await chrome.storage.local.remove('index')
      return index as unknown
    })
    await waitCovered(page, false)
    expect(await muted(s, 'http://example.com/removed')).toBe(false)

    await s.sw.evaluate((index) => chrome.storage.local.set({index}), index)
    await page.close()
  })

  it('stays clickable over a modal dialog the page opens', async () => {
    const page = await s.browser.newPage()
    await page.evaluateOnNewDocument(() => {
      addEventListener('DOMContentLoaded', () => {
        const dialog = document.createElement('dialog')
        dialog.textContent = 'page dialog'
        document.body.append(dialog)
        dialog.showModal()
      })
    })
    await page.goto('http://example.com/dialog')
    await waitCovered(page, true)
    await page.waitForFunction(() => document.querySelector('body > dialog')?.matches('[open]') === true)
    // The cover is raised above the page's dialog, which would otherwise make it inert.
    await waitCovered(page, true)
    await clickShow(page)
    await waitCovered(page, false)
    expect(await page.evaluate(() => document.querySelector('body > dialog')?.matches(':modal'))).toBe(true)
    await page.close()
  })

  it('mutes a page covered on reload after its site was added while it was open', async () => {
    const page = await s.browser.newPage()
    await page.goto('http://example.net/reload')
    await sleep(300)
    expect(await covered(page)).toBe(false)

    const p = await openPopup(s)
    await submitUnlock(p, 'notes')
    await addBookmark(p, 'example.net')
    await p.close()
    // Added while open: left as it is until it loads again.
    await sleep(300)
    expect(await covered(page)).toBe(false)

    await page.reload()
    await waitCovered(page, true)
    expect(await muted(s, 'http://example.net/reload')).toBe(true)
    await page.close()
  })

  it('covers a plain-http page that enters or leaves a protected address by the history API', async () => {
    const p = await openPopup(s)
    await submitUnlock(p, 'notes')
    await addBookmark(p, 'http://example.edu/secret', 'exact')
    await p.close()

    const page = await s.browser.newPage()
    const push = (path: string) => page.evaluate((path) => history.pushState(null, '', path), path)
    await page.goto('http://example.edu/start')
    await sleep(300)
    expect(await covered(page)).toBe(false)
    expect(await muted(s, 'http://example.edu/start')).toBe(false)

    // The frame's URL that the background sees stays at /start: the page's
    // own address decides, or the tab ends up muted with nothing to show it.
    await push('/secret')
    await waitCovered(page, true)
    expect(await page.title()).toBe('新标签页')
    expect(await muted(s, 'http://example.edu/secret')).toBe(true)
    await clickShow(page)
    await waitCovered(page, false)
    expect(await muted(s, 'http://example.edu/secret')).toBe(false)

    // Leaving while covered uncovers too.
    await push('/out')
    await push('/secret')
    await waitCovered(page, true)
    expect(await muted(s, 'http://example.edu/secret')).toBe(true)
    await push('/out-again')
    await waitCovered(page, false)
    expect(await painted(page)).toBe(true)
    expect(await muted(s, 'http://example.edu/out-again')).toBe(false)
    await page.close()
  })

  it('unmutes a secure page shown after it entered a protected address by the history API', async () => {
    // 127.0.0.1 is a secure context: the page script matches by itself, and
    // only "shown" / "covered" go by the address it reports.
    const base = `http://127.0.0.1:${server.port}`
    const p = await openPopup(s)
    await submitUnlock(p, 'notes')
    await addBookmark(p, `${base}/hidden`, 'exact')
    await p.close()

    const page = await s.browser.newPage()
    await page.goto(`${base}/start`)
    expect(await page.evaluate(() => isSecureContext)).toBe(true)
    await sleep(300)
    expect(await covered(page)).toBe(false)

    await page.evaluate(() => history.pushState(null, '', '/hidden'))
    await waitCovered(page, true)
    expect(await muted(s, `${base}/hidden`)).toBe(true)
    await clickShow(page)
    await waitCovered(page, false)
    expect(await muted(s, `${base}/hidden`)).toBe(false)
    await page.close()
  })

  it('shows the toolbar icon on the button, follows a change of icon, and says who covered the page on hover', async () => {
    const page = await s.browser.newPage()
    await page.goto('http://example.com/icon')
    await waitCovered(page, true)
    await waitIconFill(page, NIGHTSTAND_FILL)
    expect((await coverButton(page)).title).toBe('Nightstand 暂时遮住了这个页面')

    // The decoy settings write `links`; the open cover follows, and so does a page loaded after.
    const links = await s.sw.evaluate(async () => (await chrome.storage.local.get('links')).links as Record<string, unknown>)
    const next = await s.browser.newPage()
    try {
      await s.sw.evaluate((links) => chrome.storage.local.set({links: {...links, icon: 'book'}}), links)
      await waitIconFill(page, BOOK_FILL)
      expect((await coverButton(page)).fills).not.toContain(NIGHTSTAND_FILL)
      await next.goto('http://example.com/icon-next')
      await waitCovered(next, true)
      await waitIconFill(next, BOOK_FILL)
    } finally {
      await next.close()
      await page.close()
      await s.sw.evaluate((links) => chrome.storage.local.set({links}), links)
    }
  })

  it("keeps covered pages' own titles in the vault's history, shown or not, loaded or not", async () => {
    // Never shown.
    const never = await s.browser.newPage()
    await never.goto('http://example.com/titled?title=Covered%20chapter')
    await waitCovered(never, true)
    await sleep(2500)
    await never.close()
    // Never shown, closed while still loading.
    const slow = await s.browser.newPage()
    await slow.goto('http://example.com/slow?title=Covered%20slow&delay=8000', {waitUntil: 'domcontentloaded'})
    await waitCovered(slow, true)
    await sleep(3000)
    expect(await slow.evaluate(() => document.readyState)).not.toBe('complete')
    await slow.close()
    // Never shown, its own <title> empty: no title rather than the cover's.
    const untitled = await s.browser.newPage()
    await untitled.goto('http://example.com/late-title?title=&delay=0')
    await waitCovered(untitled, true)
    await sleep(2500)
    await untitled.close()
    // Shown, then covered again (switched away from) before it finished loading:
    // the look once loaded asks the covered page and keeps its title.
    const shown = await s.browser.newPage()
    await shown.goto('http://example.com/slow?title=Shown%20slow&delay=4000', {waitUntil: 'domcontentloaded'})
    await waitCovered(shown, true)
    await clickShow(shown)
    await waitCovered(shown, false)
    const other = await s.browser.newPage()
    await other.goto('http://example.org/other')
    await shown.bringToFront()
    await waitCovered(shown, true)
    await shown.waitForFunction(() => document.readyState === 'complete', {timeout: 10_000})
    await sleep(2500)
    await other.close()
    await shown.close()

    const p = await openPopup(s)
    try {
      expect(await submitUnlock(p, 'notes')).toBe(true)
      await showTab(p, '历史')
      for (const title of ['Covered chapter', 'Covered slow', 'Shown slow']) await waitText(p, title)
      expect((await listItems(p)).join('\n')).not.toContain('新标签页')
    } finally {
      await p.close()
    }
  })

  describe('the idle time setting', () => {
    let savedPrefs: unknown

    beforeAll(async () => {
      savedPrefs = await s.sw.evaluate(async () => (await chrome.storage.local.get('prefs')).prefs)
    })

    afterAll(async () => {
      await s.sw.evaluate(async (prefs) => {
        if (prefs === undefined) await chrome.storage.local.remove('prefs')
        else await chrome.storage.local.set({prefs})
      }, savedPrefs)
    })

    it('defaults to a minute, saves the choice, and is disabled with covering off', async () => {
      await s.sw.evaluate(() => chrome.storage.local.set({prefs: {cover: true, mute: true}}))
      const p = await openPopup(s)
      try {
        await submitUnlock(p, 'notes')
        await openSettings(p)
        await waitText(p, '无操作多久后重新遮住')
        const select = 'select[data-slot="native-select"]'
        await p.waitForSelector(select)
        expect(await p.$eval(select, (el) => [...(el as HTMLSelectElement).options].map((o) => o.text))).toEqual([
          '1 分钟',
          '2 分钟',
          '5 分钟'
        ])
        expect(await p.$eval(select, (el) => (el as HTMLSelectElement).value)).toBe('1')
        await p.select(select, '5')
        const prefs = () => s.sw.evaluate(async () => (await chrome.storage.local.get('prefs')).prefs as Record<string, unknown>)
        await waitStorage(s, (snapshot) => (snapshot.prefs as {idleMinutes?: unknown} | undefined)?.idleMinutes === 5)
        expect(await prefs()).toEqual({cover: true, mute: true, idleMinutes: 5})

        // The first switch in settings is "cover the page".
        const [coverSwitch] = await p.$$('[role="switch"]')
        if (!coverSwitch) throw new Error('no switch in settings')
        await coverSwitch.click()
        await p.waitForFunction((select) => (document.querySelector(select) as HTMLSelectElement).disabled, {timeout: 5000}, select)
        expect(await prefs()).toEqual({cover: false, mute: true, idleMinutes: 5})
      } finally {
        await p.close()
      }
    })
  })

  describe('the save notice', () => {
    const cover = '打开它的网页时会先遮住页面，点“显示页面”后才显示（可随时关闭增强模式）'
    const coverMute = '打开它的网页时会先遮住页面并静音，点“显示页面”后才显示（可随时关闭增强模式）'
    let savedPrefs: unknown

    beforeAll(async () => {
      savedPrefs = await s.sw.evaluate(async () => (await chrome.storage.local.get('prefs')).prefs)
    })

    afterAll(async () => {
      await s.sw.evaluate(async (prefs) => {
        if (prefs === undefined) await chrome.storage.local.remove('prefs')
        else await chrome.storage.local.set({prefs})
      }, savedPrefs)
    })

    it('mentions the cover (and the mute) only when they are on', async () => {
      const p = await openPopup(s)
      try {
        await submitUnlock(p, 'notes')
        await clickText(p, '手动添加')
        await p.type('#url', 'example.org')
        for (const [prefs, expected] of [
          [{cover: true, mute: true}, coverMute],
          [{cover: true, mute: false}, cover],
          [{cover: false, mute: true}, null]
        ] as const) {
          await s.sw.evaluate((prefs) => chrome.storage.local.set({prefs}), prefs)
          await clickText(p, '保存')
          await waitText(p, '确认保存')
          expect(await hasText(p, cover)).toBe(expected === cover)
          expect(await hasText(p, coverMute)).toBe(expected === coverMute)
          await clickText(p, '返回修改')
          await p.waitForFunction(() => !document.body.textContent?.includes('确认保存'))
        }
      } finally {
        await p.close()
      }
    })

    it('asks nothing when the site is already protected', async () => {
      const p = await openPopup(s)
      try {
        await s.sw.evaluate(() => chrome.storage.local.set({prefs: {cover: true, mute: true}}))
        await submitUnlock(p, 'notes')
        await clickText(p, '手动添加')
        await p.type('#url', 'http://www.example.com/another')
        await waitText(p, '这个网址已受保护。')
        expect(await p.$$('[data-slot=radio-group-item]')).toHaveLength(0)
        await clickText(p, '保存')
        await waitText(p, '添加当前页')
        expect(await hasText(p, '确认保存')).toBe(false)
        expect(await hasText(p, '请马上检查一下地址栏')).toBe(false)
      } finally {
        await p.close()
      }
    })
  })
})

/**
 * The idle time, in a copy of the build where a minute of it takes a second
 * and the grace after the tab goes quiet 1.5 seconds. Sound comes from an
 * oscillator far below hearing (high pitch, -60 dB), still loud enough for
 * Chrome to call the tab `audible`.
 */
describe.skipIf(!hasChrome)('covering a shown page again after the idle time (Chrome, sped up)', () => {
  let s: ChromeSession
  let server: Awaited<ReturnType<typeof startTestServer>>

  beforeAll(async () => {
    server = await startTestServer()
    const extension = patchedCopy(DIST_CHROMIUM, {
      onlyLocale: 'zh_CN',
      grantPageAccess: true,
      pageScript: [
        ['6e4*', '1e3*', 3],
        ['Math.max(1e4,', 'Math.max(1500,', 1]
      ]
    })
    s = await launchChrome({serverPort: server.port, extension, audible: true})
    const p = await openPopup(s)
    await onboard(p, 'notes')
    await addBookmark(p, 'example.com')
    await p.close()
    await turnCoverOn(s)
  })
  afterAll(async () => {
    await s?.browser.close()
    await server?.close()
    cleanupTemp()
  })

  /** Opens a protected page and shows it; the click is the last input on it. */
  async function shownPage(url: string): Promise<Page> {
    const page = await s.browser.newPage()
    await page.goto(url)
    await waitCovered(page, true)
    await clickShow(page)
    await waitCovered(page, false)
    return page
  }

  async function waitAudible(url: string, expected: boolean): Promise<void> {
    const deadline = Date.now() + 8000
    while ((await s.sw.evaluate(async (url) => (await chrome.tabs.query({url}))[0]?.audible === true, url)) !== expected) {
      if (Date.now() > deadline) throw new Error(`tab never turned audible=${expected}`)
      await sleep(100)
    }
  }

  /** Starts a tone the page can turn on and off (the Show click allows it to play). */
  async function startTone(page: Page): Promise<void> {
    await page.evaluate(() => {
      const context = new AudioContext()
      const oscillator = context.createOscillator()
      oscillator.frequency.value = 17_000
      const gain = context.createGain()
      gain.gain.value = 0.001
      oscillator.connect(gain).connect(context.destination)
      oscillator.start()
      ;(window as unknown as {tone: GainNode}).tone = gain
    })
  }

  function setTone(page: Page, on: boolean): Promise<void> {
    return page.evaluate((on) => {
      ;(window as unknown as {tone: GainNode}).tone.gain.value = on ? 0.001 : 0
    }, on)
  }

  it('covers and mutes a page without input once the idle time is up', async () => {
    const url = 'http://example.com/idle'
    const page = await shownPage(url)
    await waitCovered(page, true)
    expect(await page.title()).toBe('新标签页')
    expect(await muted(s, url)).toBe(true)
    await page.close()
  })

  it('stays shown while the tab plays sound, through a short silence, and covers once it stays quiet', async () => {
    const url = 'http://example.com/playing'
    const page = await shownPage(url)
    await startTone(page)
    await waitAudible(url, true)
    await sleep(2500)
    expect(await covered(page)).toBe(false)

    // A gap shorter than the grace (buffering, a silent scene) keeps it shown.
    await setTone(page, false)
    await waitAudible(url, false)
    await sleep(300)
    await setTone(page, true)
    await waitAudible(url, true)
    await sleep(2500)
    expect(await covered(page)).toBe(false)

    // Quiet for good: covered about two seconds plus the grace later.
    await setTone(page, false)
    await waitCovered(page, true, 10_000)
    expect(await muted(s, url)).toBe(true)
    await page.close()
  })

  it('takes a new idle time on a shown page at once, counted from its last input', async () => {
    const prefs = (idleMinutes: number) =>
      s.sw.evaluate((idleMinutes) => chrome.storage.local.set({prefs: {cover: true, mute: true, idleMinutes}}), idleMinutes)
    await prefs(5)
    try {
      const page = await shownPage('http://example.com/longer')
      await sleep(2500)
      expect(await covered(page)).toBe(false)
      await prefs(1)
      await waitCovered(page, true, 2000)
      await page.close()
    } finally {
      await s.sw.evaluate(() => chrome.storage.local.remove('prefs'))
    }
  })
})
