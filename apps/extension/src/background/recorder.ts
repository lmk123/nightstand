import {addressKey, hostOf, isUntitled, sealTrayRecord} from '@nightstand/core'
import {isChromiumLike} from '@/lib/browser'
import {serialQueue} from '@/lib/concurrency'
import {appendToTray, dropFromTray, loadStamp} from '@/platform/storage'
import {forgetUrl, getMatcher, isOwnPage} from './cleaner'
import {askPageTitle, isCoverTitle} from './page-title'
import {coveringOn} from './prefs'

/**
 * Keeps the vault's history while it is locked: each protected page a tab
 * settles on is sealed with the vault's public key (`stamp`) and added to the
 * tray, for the popup to merge on the next unlock. The background can add
 * records but never read them (see core `crypto/tray.ts`); the browser's own
 * history of the page is deleted as usual by the cleaner.
 *
 * Tabs, not `history.onVisited`, are the source: a tab's address is where a
 * server redirect ended, and its title arrives with tab updates (a visit
 * usually has none yet). A tab must stay on an address for `SETTLE_MS`
 * before it is recorded, which leaves out pages a script redirects away from
 * at once. It needn't have finished loading (images can take long): a page
 * still loading is recorded once it has a title, and at `complete` without.
 * Incognito tabs are never recorded.
 *
 * With covering on, the page's own title comes from its page script (see
 * `pageTitle`).
 *
 * A page whose address isn't protected is recorded when its title contains
 * a keyword; its address is then deleted from history here too, since the
 * cleaner only sees titles the tab reports, not one a cover masks at once.
 *
 * One record per navigation (a new document, a reload, a new address; not
 * a fragment change, see `startsVisit`): a page that changes its title later
 * (unread counts) is not visited again.
 * Its title only completes a visit recorded without one (a late title, or
 * the cover's), or replaces one taken while loading at the first look after
 * (a page may still change it while loading), with a second record at the
 * same time, which merges as a title and not as a visit (see core `mergeVisits`).
 */

const SETTLE_MS = 1500

const timers = new Map<number, ReturnType<typeof setTimeout>>()

/**
 * Navigations seen per tab (in memory only). A tab with none since the
 * service worker started gets no record: its update can only be a title
 * change of a visit recorded before the restart, since a navigation always
 * brings its own `loading` / URL update.
 */
const navigations = new Map<number, number>()

interface Recorded {
  url: string
  title: string
  at: number
  /** The tab's navigation count when it was recorded. */
  navigation: number
  /** Recorded while loading, not looked at since it finished. */
  provisional: boolean
}

/** The last visit recorded per tab (in memory only). */
const lastRecorded = new Map<number, Recorded>()

/** Each tab's address as of its last update (in memory only). */
const addresses = new Map<number, string>()

/**
 * Per tab, the navigation whose URL update came (in memory only). Until a
 * navigation commits, its tab keeps the last page's address and title.
 */
const committed = new Map<number, number>()

/**
 * Per tab, the navigation whose `complete` update came (in memory only): a
 * frame loading later turns the tab back to `loading` with no update.
 */
const completed = new Map<number, number>()

/** Every write of the tray goes through here: the popup never writes it. */
const trayWrites = serialQueue()

/** The tab's title, or none for the address a page without one shows (see `isUntitled`). */
function realTitle(url: string, title: string | undefined): string {
  const text = (title ?? '').trim()
  return !text || isUntitled({url, title: text}) ? '' : text
}

/**
 * Is a loading tab on its current navigation's page yet? Its URL update says
 * so. Chromium sends none for a reload (or the same address again), only
 * `loading` once it commits; until then `pendingUrl` holds that same address.
 */
function onNewPage(tabId: number, tab: chrome.tabs.Tab, navigation: number): boolean {
  if (committed.get(tabId) === navigation) return true
  return isChromiumLike && tab.pendingUrl === undefined && tab.url === addresses.get(tabId)
}

/**
 * The page's title as the tab shows it, or, with covering on (the tab may
 * carry the cover's neutral title instead), as its page script knows it.
 * With no answer (a PDF, a page script cut off by an update), or one from a
 * page at another address (the history API moved it on meanwhile), the
 * tab's title, read along with `url`, goes, unless it is the cover's. A
 * covered page never shown that sets its title by script once settled still
 * goes without one: the cover masks it before the tab reports it.
 */
async function pageTitle(tabId: number, url: string, tabTitle: string | undefined): Promise<string> {
  if (!(await coveringOn())) return tabTitle ?? ''
  const reply = await askPageTitle(tabId)
  if (reply && addressKey(reply.url) === addressKey(url)) return reply.title
  return isCoverTitle(tabTitle) ? '' : (tabTitle ?? '')
}

async function record(tabId: number): Promise<void> {
  // Read before the tab: a navigation after this is recorded by its own update.
  const navigation = navigations.get(tabId)
  if (navigation === undefined) return
  const tab = await chrome.tabs.get(tabId).catch(() => undefined)
  if (!tab || tab.incognito) return
  const loading = tab.status === 'loading' && completed.get(tabId) !== navigation
  // Not on the new page yet: its URL update, title or `complete` schedules it again.
  if (loading && !onNewPage(tabId, tab, navigation)) return
  const url = tab.url
  if (!url || isOwnPage(url) || !hostOf(url)) return
  const matcher = await getMatcher()
  if (matcher.isEmpty) return
  const byAddress = await matcher.matches(url)
  if (!byAddress && !matcher.hasTitles) return
  const stamp = await loadStamp()
  const last = lastRecorded.get(tabId)
  const same = last?.navigation === navigation ? last : undefined
  if (same && addressKey(same.url) !== addressKey(url)) return
  // The first look once loaded settles one taken while loading, title or not:
  // a title the page sets later (an unread count) never replaces it.
  const settling = same?.provisional === true && !loading
  // Same navigation: only a title for a visit recorded without one, or a new
  // one as it settles. Decided before asking the page script, which takes time.
  if (same?.title && !settling) return
  // A page that may be protected by its title alone is looked at without a
  // key too: its address still has to leave history.
  if (!stamp && byAddress) return
  // Off protected addresses only a covered tab (the cover's title) is asked:
  // asking every page the browser shows would wait on many with no page script.
  const shownTitle = byAddress || isCoverTitle(tab.title) ? await pageTitle(tabId, url, tab.title) : (tab.title ?? '')
  const title = realTitle(url, shownTitle)
  if (!byAddress) {
    // Recorded before by its title: a title that no longer matches only leaves it as it was.
    if (!title || !(await matcher.matchesTitle(title))) return
    await forgetUrl(url)
  }
  // No key yet (a vault from an older build not unlocked since): nothing to seal with.
  if (!stamp) return
  // No title yet: a title update or `complete` schedules it again.
  if (loading && !title) return
  if (same) {
    if (settling) same.provisional = false
    if (!title || title === same.title) return
  }
  const visit = {url, title, at: same?.at ?? Date.now()}
  // Closed meanwhile (the page script's answer takes up to a second): its record still goes.
  if (navigations.has(tabId)) lastRecorded.set(tabId, {...visit, navigation, provisional: loading})
  const item = await sealTrayRecord(stamp, visit)
  // Past `TRAY_MAX_PAGES` the oldest page goes (see core `tray-pages.ts`).
  await trayWrites(() => appendToTray(item))
}

function schedule(tabId: number): void {
  clearTimeout(timers.get(tabId))
  timers.set(
    tabId,
    setTimeout(() => {
      timers.delete(tabId)
      look(tabId)
    }, SETTLE_MS)
  )
}

/** Per tab, the last look queued (in memory only). */
const looks = new Map<number, Promise<void>>()

/**
 * One look at a time per tab: `record` waits (up to a second on the
 * page script) before it reads `lastRecorded`, and two overlapping looks would
 * each take the visit for a new one.
 */
function look(tabId: number): void {
  const run = (looks.get(tabId) ?? Promise.resolve()).then(() => record(tabId)).catch(console.error)
  looks.set(tabId, run)
  void run.then(() => {
    if (looks.get(tabId) === run) looks.delete(tabId)
  })
}

/** Drops the records the popup has merged into the vault. */
export function dropTrayItems(ids: readonly string[]): Promise<void> {
  const done = new Set(ids)
  return trayWrites(() => dropFromTray(done))
}

/**
 * Does this update start a new visit? A new document or a new address does,
 * whatever page it is on (coming back to the same address later counts
 * again), but not a move within the page: a fragment change (or a trailing
 * slash) keeps its address in history (see core `addressKey`).
 */
function startsVisit(tabId: number, change: chrome.tabs.OnUpdatedInfo): boolean {
  if (change.url !== undefined) {
    const before = addresses.get(tabId)
    return before === undefined || before === change.url || addressKey(before) !== addressKey(change.url)
  }
  return change.status === 'loading'
}

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (startsVisit(tabId, change)) navigations.set(tabId, (navigations.get(tabId) ?? 0) + 1)
  if (change.url !== undefined) {
    addresses.set(tabId, change.url)
    committed.set(tabId, navigations.get(tabId) ?? 0)
  }
  if (change.status === 'complete') completed.set(tabId, navigations.get(tabId) ?? 0)
  // `loading` too: a reload has no URL update, and its page may keep its title.
  if (change.status !== undefined || change.url !== undefined) schedule(tabId)
  // A title alone never pushes back a pending record: a page whose title
  // keeps changing (an unread count blinking) would never be recorded. With
  // none pending it may complete a visit recorded without one.
  else if (change.title !== undefined && !timers.has(tabId)) schedule(tabId)
})

// A page loaded out of sight (prerendered) swapped in under a new tab id: a navigation of its own.
chrome.tabs.onReplaced.addListener((addedTabId) => {
  const navigation = (navigations.get(addedTabId) ?? 0) + 1
  navigations.set(addedTabId, navigation)
  committed.set(addedTabId, navigation)
  schedule(addedTabId)
})

chrome.tabs.onRemoved.addListener((tabId) => {
  clearTimeout(timers.get(tabId))
  timers.delete(tabId)
  lastRecorded.delete(tabId)
  navigations.delete(tabId)
  addresses.delete(tabId)
  committed.delete(tabId)
  completed.delete(tabId)
})
