/**
 * Messages between the popup and the background. Plaintext hosts/URLs travel
 * only in memory (runtime messaging) and are never persisted. The vault key
 * is never sent.
 */
export type BackgroundRequest =
  /** Delete existing history for newly protected sites / exact URLs / title keywords. */
  | {type: 'purge'; hosts: string[]; urls: string[]; keywords: string[]}
  /**
   * Drop these tray records (by `trayItemId`): the popup merged them into
   * the vault, or the user deleted the history they hold. Only the background writes the tray, so this can't race its
   * appends. A request that never arrives leaves them in the tray; the
   * vault's `trayMerged` keeps the next unlock from merging them again.
   */
  | {type: 'drained'; ids: string[]}

/** Background → popup. */
export type PopupNotice = {type: 'panic'}

/**
 * Page script (content script on every http(s) page) → background, before
 * `send` adds the page's address (see `PageRequest`).
 */
export type PageRequestBody =
  /**
   * Is this page protected, and was this tab showing a protected page
   * already? Reply: `{inside: boolean, shown: boolean}`.
   */
  | {type: 'pageQuery'}
  /** The user chose to show the page: unmute the tab. */
  | {type: 'pageShown'}
  /** The page covered itself again (tab hidden, idle): mute the tab. */
  | {type: 'pageCovered'}
  /**
   * The page has gone without input for the idle time: is its tab playing
   * sound? (Then it stays shown until the background sends `quiet`.) Reply
   * adds `playing`.
   */
  | {type: 'pagePlaying'}

/**
 * Page script → background. Only the tab that sent it is ever affected, and
 * only while it is on a protected page (the background checks the tab's URL
 * itself). `url` is the page's address now (`location.href`): the sender's
 * frame URL stays at the document's first address through history API
 * changes. `title` is the page's own title (not the cover's), for title
 * keyword rules. Both only go page → background; no reply carries either.
 */
export type PageRequest = PageRequestBody & {url: string; title: string}

/**
 * Background → page script, the answer to every `PageRequest`. `{}` means
 * the background couldn't tell: the page script keeps the page covered.
 */
export type PageReply = {inside: boolean; shown: boolean; playing?: boolean} | Record<string, never>

/** Background → page script. */
export type PageNotice =
  /** Cover now (the browser window lost focus). */
  | {type: 'cover'}
  /** The tab's URL changed without a new document (history API): match again. */
  | {type: 'recheck'}
  /** The shown tab stopped playing sound (`audible` turned false). */
  | {type: 'quiet'}
  /**
   * What is the page's own title (not the cover's neutral one)? For the
   * history recorder, which records covered pages too. Answered with a
   * `PageTitleReply`: page → background only, like every request.
   */
  | {type: 'title'}

/** The page script's answer to a `title` notice: its own title and current address. */
export type PageTitleReply = {title: string; url: string}

export function isPageTitleReply(value: unknown): value is PageTitleReply {
  const {title, url} = (value ?? {}) as {title?: unknown; url?: unknown}
  return typeof title === 'string' && typeof url === 'string'
}

export function isPageRequest(message: unknown): message is PageRequest {
  const {type, url, title} = (message ?? {}) as {type?: unknown; url?: unknown; title?: unknown}
  return (
    typeof url === 'string' &&
    typeof title === 'string' &&
    (type === 'pageQuery' || type === 'pageShown' || type === 'pageCovered' || type === 'pagePlaying')
  )
}

export function isPageNotice(message: unknown): message is PageNotice {
  const type = (message as {type?: unknown} | null)?.type
  return type === 'cover' || type === 'recheck' || type === 'quiet' || type === 'title'
}

export function sendToBackground(request: BackgroundRequest): Promise<unknown> {
  return chrome.runtime.sendMessage(request)
}

export function isBackgroundRequest(message: unknown): message is BackgroundRequest {
  const {type, hosts, urls, keywords, ids} = (message ?? {}) as Record<string, unknown>
  const strings = (value: unknown) => Array.isArray(value) && value.every((v) => typeof v === 'string')
  return (type === 'purge' && strings(hosts) && strings(urls) && strings(keywords)) || (type === 'drained' && strings(ids))
}

export function isPopupNotice(message: unknown): message is PopupNotice {
  return (message as {type?: unknown} | null)?.type === 'panic'
}
