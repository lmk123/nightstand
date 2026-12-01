import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {AppWindow, Lock, Pause, Pencil, Play, Plus, Search, SlidersHorizontal, Star, Trash2, X} from 'lucide-react'
import {coverageOf, findBookmark, hostOf, searchByText, type Bookmark, type HistoryItem, type VaultData} from '@nightstand/core'
import {cn} from 'cn'
import {Button} from '@/components/ui/button'
import {t} from '@/platform/i18n'
import {SiteAvatar} from '../components/Avatar'
import {Segmented} from '../components/ChoiceCards'
import {CoverNotice} from '../components/CoverNotice'
import {CoverToggle} from '../components/CoverToggle'
import {Header} from '../components/Header'
import {buttonClass, outlineButtonClass} from '../components/styles'
import {HelpLink} from '../help'
import {usePageAccess} from '../prefs'
import {visitedAgo} from '../time'
import {itemTitle} from '../title'

export type VaultTab = 'bookmarks' | 'history'

type Row = {key: string; bookmark: Bookmark; item?: undefined} | {key: string; item: HistoryItem; bookmark?: undefined}

/**
 * A row's tooltip repeats its title (never the URL), and only when the
 * ellipsis cuts it off; set on hover since that depends on the laid-out width.
 */
function showCutOffTitle(row: HTMLElement): void {
  const text = row.querySelector<HTMLElement>('[data-row-title]')
  // Not a row (the row's own buttons carry a `title` React set): leave it.
  if (!text) return
  if (text.scrollWidth > text.clientWidth) row.title = text.textContent ?? ''
  else row.removeAttribute('title')
}

/** Row buttons that only show on hover / focus, or always on the selected row. */
function rowButtonClass(selected: boolean, alwaysShown = false): string {
  return cn(
    'rounded-lg',
    selected
      ? 'hover:bg-accent-line/60 text-accent-foreground'
      : !alwaysShown && 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
  )
}

export function VaultList({
  data,
  tab,
  onTab,
  notice,
  skipCoverNotice,
  onSkipCoverNotice,
  onOpenBookmark,
  onEditBookmark,
  onTogglePause,
  onOpenHistory,
  onBookmarkHistory,
  onDeleteHistory,
  onClearHistory,
  onAddCurrent,
  onAddManual,
  onSettings,
  onLock
}: {
  data: VaultData
  tab: VaultTab
  onTab: (tab: VaultTab) => void
  notice?: React.ReactNode
  skipCoverNotice: boolean
  onSkipCoverNotice: (skip: boolean) => Promise<void>
  onOpenBookmark: (bookmark: Bookmark) => void
  onEditBookmark: (bookmark: Bookmark) => void
  /** Pauses the rules covering a protected bookmark, or resumes those of a paused one. */
  onTogglePause: (bookmark: Bookmark) => void
  onOpenHistory: (item: HistoryItem) => void
  onBookmarkHistory: (item: HistoryItem) => void
  onDeleteHistory: (item: HistoryItem) => void
  onClearHistory: () => Promise<void>
  onAddCurrent: () => void
  onAddManual: () => void
  onSettings: () => void
  onLock: () => void
}) {
  const [query, setQuery] = useState('')
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [confirmingClear, setConfirmingClear] = useState(false)
  // The header toggle's prefs and `turnOn`, while the sheet before turning on is open.
  const [coverNotice, setCoverNotice] = useState<{mute: boolean; granted: boolean; turnOn: () => void} | null>(null)
  // "Don't show again" counts only once access is granted (without it, the tick
  // is stored before the prompt is answered; see CoverNotice). Until access is
  // known, turning on waits: the toggle is disabled while off.
  const access = usePageAccess()
  const showCoverNotice = !skipCoverNotice || access !== true
  const total = tab === 'bookmarks' ? data.bookmarks.length : data.history.length
  // The names the list shows, worked out once per change of the data rather
  // than for every item at each keystroke of a search.
  const items: readonly (Bookmark | HistoryItem)[] = tab === 'bookmarks' ? data.bookmarks : data.history
  const titles = useMemo(() => new Map(items.map((item) => [item, itemTitle(item)])), [items])
  const shownTitle = useCallback((item: Bookmark | HistoryItem) => titles.get(item) ?? itemTitle(item), [titles])
  const visible = useMemo<Row[]>(
    () =>
      tab === 'bookmarks'
        ? searchByText(data.bookmarks, query, shownTitle).map((bookmark) => ({key: bookmark.id, bookmark}))
        : searchByText(data.history, query, shownTitle).map((item) => ({key: item.url, item})),
    [tab, data.bookmarks, data.history, query, shownTitle]
  )
  // Opening a site is never a single click: a stray click on a shared screen
  // must not load it. A click (or the arrow keys) only selects a row; its
  // "Open" button or Enter opens it. While searching, the first match is
  // selected, so Enter opens exactly the row that is highlighted.
  const selected = visible.find((r) => r.key === selectedKey) ?? (query.trim() ? visible[0] : undefined)
  const listRef = useRef<HTMLUListElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  // Focus goes back where it was when the sheet opened (else the search box, where ↑↓ and ↵ work).
  const returnFocus = useRef<Element | null>(null)
  useEffect(() => {
    if (coverNotice || !returnFocus.current) return
    const back = returnFocus.current
    returnFocus.current = null
    if (back instanceof HTMLElement && back !== document.body && back.isConnected) back.focus()
    else searchRef.current?.focus()
  }, [coverNotice])

  useEffect(() => {
    listRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView({block: 'nearest'})
  }, [selected])

  // A render can cut off or uncover the hovered row's title with the pointer
  // still on it (selecting the row sets it bold): check again.
  useLayoutEffect(() => {
    const hovered = listRef.current?.querySelector<HTMLElement>('[data-row]:hover')
    if (hovered) showCutOffTitle(hovered)
  })

  function open(row: Row) {
    if (row.bookmark) onOpenBookmark(row.bookmark)
    else onOpenHistory(row.item)
  }

  function moveSelection(step: 1 | -1) {
    if (visible.length === 0) return
    const at = selected ? visible.indexOf(selected) : -1
    const next = at === -1 ? (step === 1 ? 0 : visible.length - 1) : (at + step + visible.length) % visible.length
    setSelectedKey(visible[next]!.key)
  }

  /** A history item shows the icon of a bookmark on the same host, if any (it has none of its own). */
  function iconFor(url: string): string | undefined {
    const host = hostOf(url)
    return data.bookmarks.find((b) => b.icon && hostOf(b.url) === host)?.icon
  }

  return (
    // Tall enough for the sheet while it is open, however short the list.
    <div className={cn('relative flex max-h-[580px] flex-col', coverNotice && 'min-h-[480px]')}>
      {/* Out of reach behind the sheet: Tab and Enter must not open a site or click the toggle. */}
      <div className="contents" inert={coverNotice !== null}>
        <Header
          bordered={false}
          title={
            <>
              {t('vaultTitle')}
              <span className="bg-track text-subtle-foreground rounded-full px-2 py-px text-xs font-medium">{total}</span>
            </>
          }
          actions={
            <>
              <CoverToggle
                disabled={access === null}
                confirmOn={
                  showCoverNotice
                    ? (turnOn, current) => {
                        returnFocus.current = document.activeElement
                        setCoverNotice({mute: current.mute, granted: access === true, turnOn})
                      }
                    : undefined
                }
              />
              <Button
                variant="ghost"
                size="icon-lg"
                className="text-subtle-foreground rounded-[10px]"
                onClick={onSettings}
                aria-label={t('settings')}
                title={t('settings')}
              >
                <SlidersHorizontal />
              </Button>
              <Button
                variant="ghost"
                size="icon-lg"
                className="text-subtle-foreground rounded-[10px]"
                onClick={onLock}
                aria-label={t('lock')}
                title={t('lock')}
              >
                <Lock />
              </Button>
            </>
          }
        />
        <div className="px-3 pb-2">
          <Segmented
            label={t('tabsLabel')}
            value={tab}
            onChange={(next) => {
              onTab(next)
              setSelectedKey(null)
              setConfirmingClear(false)
            }}
            options={[
              {value: 'bookmarks', label: t('tabBookmarks')},
              {value: 'history', label: t('tabHistory')}
            ]}
          />
        </div>
        {notice}
        {total > 0 && (
          <div className="px-3 pb-2">
            <label className="bg-card focus-within:border-ring focus-within:ring-ring/25 flex h-10 items-center gap-2 rounded-[10px] border px-3 focus-within:ring-3">
              <Search className="text-muted-foreground size-4 shrink-0" aria-hidden />
              <input
                ref={searchRef}
                autoFocus
                aria-label={t('vaultSearchPlaceholder')}
                placeholder={t('vaultSearchPlaceholder')}
                className="placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-sm outline-none"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  setSelectedKey(null)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault()
                    moveSelection(e.key === 'ArrowDown' ? 1 : -1)
                  } else if (e.key === 'Enter' && !e.nativeEvent.isComposing && selected) {
                    // isComposing: Enter that confirms an IME candidate must not open anything.
                    e.preventDefault()
                    open(selected)
                  }
                }}
              />
            </label>
          </div>
        )}
        <ul ref={listRef} className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2">
          {total === 0 && (
            <li className="text-muted-foreground grid grid-cols-1 justify-items-center gap-2 px-6 py-8 text-center text-[13px] leading-relaxed">
              {t(tab === 'bookmarks' ? 'vaultEmpty' : 'historyEmpty')}
              {tab === 'history' && <HelpLink topic="history" label="faqHistoryLink" />}
            </li>
          )}
          {total > 0 && visible.length === 0 && <li className="text-muted-foreground p-6 text-center text-[13px]">{t('noMatches')}</li>}
          {visible.map((row) => {
            const isSelected = row.key === selected?.key
            const url = row.bookmark?.url ?? row.item!.url
            const title = shownTitle(row.bookmark ?? row.item!)
            const coverage = row.bookmark ? coverageOf(data.rules, url) : null
            const paused = coverage === 'paused'
            return (
              <li
                key={row.key}
                aria-current={isSelected || undefined}
                className={cn(
                  'group flex h-12 shrink-0 items-center gap-1 rounded-[10px] pr-1.5',
                  isSelected ? 'bg-accent text-accent-foreground shadow-[inset_0_0_0_1px_var(--accent-line)]' : 'hover:bg-muted'
                )}
              >
                <button
                  type="button"
                  data-row
                  className="focus-visible:ring-ring/50 flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-[10px] px-2 text-left outline-none focus-visible:ring-2"
                  onMouseEnter={(e) => showCutOffTitle(e.currentTarget)}
                  onClick={(e) => {
                    setSelectedKey(row.key)
                    // A mouse click hands focus back to the search box, where ↑↓ and ↵
                    // work (detail 0 = a keyboard "click": keep focus on the row).
                    if (e.detail > 0) searchRef.current?.focus()
                  }}
                  onKeyDown={(e) => {
                    // A row reached with Tab: the first Enter selects it, the next opens it.
                    if (e.key === 'Enter' && isSelected) {
                      e.preventDefault()
                      open(row)
                    }
                  }}
                >
                  {/* Title only: some domains are revealing on their own, so the
                      list never shows the URL, not even in a tooltip. */}
                  <span className={cn('contents', paused && '*:opacity-50')}>
                    <SiteAvatar text={title} icon={row.bookmark ? row.bookmark.icon : iconFor(url)} />
                    <span data-row-title className={cn('min-w-0 flex-1 truncate text-sm', isSelected && 'font-medium')}>
                      {title}
                    </span>
                  </span>
                  {paused && <span className="bg-track text-subtle-foreground shrink-0 rounded-full px-2 py-px text-[11px]">{t('entryPaused')}</span>}
                  {row.item && !isSelected && (
                    <span className="text-muted-foreground shrink-0 text-[11px] group-hover:hidden">{visitedAgo(row.item.lastVisitedAt)}</span>
                  )}
                </button>
                {row.bookmark ? (
                  <>
                    {coverage !== 'none' && (
                      // Always shown on a paused row, so it is clear how to resume.
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className={rowButtonClass(isSelected, paused)}
                        onClick={() => onTogglePause(row.bookmark)}
                        aria-label={t(paused ? 'resumeEntry' : 'pauseEntry')}
                        title={t(paused ? 'resumeEntry' : 'pauseEntry')}
                      >
                        {paused ? <Play /> : <Pause />}
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className={rowButtonClass(isSelected)}
                      onClick={() => onEditBookmark(row.bookmark)}
                      aria-label={t('edit')}
                      title={t('edit')}
                    >
                      <Pencil />
                    </Button>
                  </>
                ) : (
                  <>
                    {!findBookmark(data.bookmarks, url) && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className={rowButtonClass(isSelected)}
                        onClick={() => onBookmarkHistory(row.item)}
                        aria-label={t('historyAddBookmark')}
                        title={t('historyAddBookmark')}
                      >
                        <Star />
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className={rowButtonClass(isSelected)}
                      onClick={() => onDeleteHistory(row.item)}
                      aria-label={t('historyDelete')}
                      title={t('historyDelete')}
                    >
                      <X />
                    </Button>
                  </>
                )}
                {isSelected && (
                  // The ↵ hint is a pseudo-element, so the button's text stays just "打开".
                  <Button size="sm" className="rounded-lg pr-2.5 pl-3 after:rounded after:border after:border-current/45 after:px-1 after:text-[11px] after:leading-[15px] after:opacity-80 after:content-['↵']" onClick={() => open(row)}>
                    {t('vaultOpen')}
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
        {visible.length > 0 && (
          <p className="text-muted-foreground px-[18px] py-1.5 text-[11px]" aria-hidden>
            {t('vaultKeysHint')}
          </p>
        )}
        {tab === 'bookmarks' ? (
          <footer className="border-line grid grid-cols-2 gap-2 border-t p-3 pt-2.5">
            <Button className={buttonClass} onClick={onAddCurrent}>
              <AppWindow />
              {t('addCurrentTab')}
            </Button>
            <Button variant="outline" className={cn(buttonClass, outlineButtonClass)} onClick={onAddManual}>
              <Plus />
              {t('addManually')}
            </Button>
          </footer>
        ) : (
          data.history.length > 0 && (
            <footer className="border-line flex gap-2 border-t p-3 pt-2.5">
              {confirmingClear ? (
                <>
                  <Button
                    variant="destructive"
                    className={buttonClass}
                    onClick={() => void onClearHistory().then(() => setConfirmingClear(false), console.error)}
                  >
                    <Trash2 />
                    {t('historyClearConfirm')}
                  </Button>
                  <Button variant="ghost" className={cn(buttonClass, 'text-subtle-foreground')} onClick={() => setConfirmingClear(false)}>
                    {t('cancel')}
                  </Button>
                </>
              ) : (
                <Button variant="outline" className={cn(buttonClass, outlineButtonClass)} onClick={() => setConfirmingClear(true)}>
                  <Trash2 />
                  {t('historyClear')}
                </Button>
              )}
            </footer>
          )
        )}
      </div>
      {coverNotice && (
        <CoverNotice
          mute={coverNotice.mute}
          granted={coverNotice.granted}
          skipped={skipCoverNotice}
          turnOn={coverNotice.turnOn}
          onSkipChange={onSkipCoverNotice}
          onClose={() => setCoverNotice(null)}
        />
      )}
    </div>
  )
}
