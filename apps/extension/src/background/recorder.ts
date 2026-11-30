import {addressKey, hostOf, isUntitled, sealTrayRecord} from '@nightstand/core'
import {serialQueue} from '@/lib/concurrency'
import {appendToTray, dropFromTray, loadStamp} from '@/platform/storage'
import {getMatcher, isOwnPage} from './cleaner'
import {titleMayBeCovered} from './cover'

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
 * at once. Incognito tabs are never recorded.
 *
 * One record per navigation (a new document, a reload, a new address; not
 * a fragment change, see `startsVisit`): a page that changes its title later
 * (unread counts) is not visited again.
 * Its title only completes a visit recorded without one (a late title, or
 * the cover's), with a second record at the same time, which merges as a
 * title and not as a visit (see core `mergeVisits`).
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
}

/** The last visit recorded per tab (in memory only). */
const lastRecorded = new Map<number, Recorded>()

/** Each tab's address as of its last update (in memory only). */
const addresses = new Map<number, string>()

/** Every write of the tray goes through here: the popup never writes it. */
const trayWrites = serialQueue()

/** Chrome and Firefox show the address as the title of a page that has none. */
function realTitle(url: string, title: string | undefined): string {
  const text = (title ?? '').trim()
  if (!text || isUntitled({url, title: text}) || text === url.replace(/^https?:\/\//, '')) return ''
  return text
}

async function record(tabId: number): Promise<void> {
  // Read before the tab: a navigation after this is recorded by its own update.
  const navigation = navigations.get(tabId)
  if (navigation === undefined) return
  const tab = await chrome.tabs.get(tabId).catch(() => undefined)
  // Still loading: its `complete` update schedules it again.
  if (!tab || tab.incognito || tab.status === 'loading') return
  const url = tab.url
  if (!url || isOwnPage(url) || !hostOf(url)) return
  const matcher = await getMatcher()
  if (matcher.isEmpty || !(await matcher.matches(url))) return
  const stamp = await loadStamp()
  // No key yet (a vault from an older build not unlocked since): nothing to seal with.
  if (!stamp) return
  // While covered the tab carries the cover's neutral title, not the page's.
  const title = (await titleMayBeCovered(tabId)) ? '' : realTitle(url, tab.title)
  const last = lastRecorded.get(tabId)
  const same = last?.navigation === navigation ? last : undefined
  // Same navigation: only a title for a visit recorded without one.
  if (same && (addressKey(same.url) !== addressKey(url) || same.title || !title)) return
  const visit = {url, title, at: same?.at ?? Date.now()}
  lastRecorded.set(tabId, {...visit, navigation})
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
      record(tabId).catch(console.error)
    }, SETTLE_MS)
  )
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
  if (change.url !== undefined) addresses.set(tabId, change.url)
  if (change.status === 'complete' || change.url !== undefined) schedule(tabId)
  // A title alone never pushes back a pending record: a page whose title
  // keeps changing (an unread count blinking) would never be recorded. With
  // none pending it may complete a visit recorded without one.
  else if (change.title !== undefined && !timers.has(tabId)) schedule(tabId)
})

// A page loaded out of sight (prerendered) swapped in under a new tab id: a navigation of its own.
chrome.tabs.onReplaced.addListener((addedTabId) => {
  navigations.set(addedTabId, (navigations.get(addedTabId) ?? 0) + 1)
  schedule(addedTabId)
})

chrome.tabs.onRemoved.addListener((tabId) => {
  clearTimeout(timers.get(tabId))
  timers.delete(tabId)
  lastRecorded.delete(tabId)
  navigations.delete(tabId)
  addresses.delete(tabId)
})
