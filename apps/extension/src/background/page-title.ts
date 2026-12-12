import {isPageTitleReply, type PageNotice, type PageTitleReply} from '@/platform/messages'
import {t} from '@/platform/i18n'
import {coveringOn} from './prefs'

/** How long the background waits for a page script's title. */
const TITLE_REPLY_MS = 1000

/**
 * The page's own title and address, from its page script (covered or not);
 * undefined when there is none to ask (cut off by an update, a PDF) or it
 * doesn't answer within `TITLE_REPLY_MS`.
 */
export async function askPageTitle(tabId: number): Promise<PageTitleReply | undefined> {
  const notice: PageNotice = {type: 'title'}
  const late = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), TITLE_REPLY_MS))
  const asked = chrome.tabs.sendMessage(tabId, notice, {frameId: 0}).catch(() => undefined)
  const reply: unknown = await Promise.race([asked, late])
  return isPageTitleReply(reply) ? reply : undefined
}

/** The neutral title the cover gives a covered tab: never the page's own. */
export function isCoverTitle(title: string | undefined): boolean {
  return title === t('coverTitle')
}

/**
 * A tab's page title, for matching title keywords: the tab's own, except
 * when it is the cover's neutral one (covering on): then the page script is
 * asked. Only such tabs are asked, so going over every tab (the panic
 * shortcut) doesn't wait on tabs without a page script.
 */
export async function tabPageTitle(tab: chrome.tabs.Tab): Promise<string> {
  if (!isCoverTitle(tab.title)) return tab.title ?? ''
  if (tab.id === undefined || !(await coveringOn())) return ''
  return (await askPageTitle(tab.id))?.title ?? ''
}
