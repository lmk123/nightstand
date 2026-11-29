import {useEffect, useMemo, useRef, useState} from 'react'
import {AppWindow, Bookmark, Lock, Pause, Pencil, Play, Plus, Search, SlidersHorizontal} from 'lucide-react'
import {searchEntries, textMatches, type EntryBookmark, type VaultEntry} from '@nightstand/core'
import {cn} from 'cn'
import {Button} from '@/components/ui/button'
import {t} from '@/platform/i18n'
import {SiteAvatar} from '../components/Avatar'
import {CoverNotice} from '../components/CoverNotice'
import {CoverToggle} from '../components/CoverToggle'
import {Header} from '../components/Header'
import {buttonClass, outlineButtonClass} from '../components/styles'
import {usePageAccess} from '../prefs'
import {entryTitle} from '../title'

/** A list selection: an entry, or one of its bookmarks. */
interface Selection {
  entryId: string
  bookmarkId?: string
}

/** A row of the list: an entry, or a bookmark shown under its (selected) entry. */
interface Row {
  entry: VaultEntry
  bookmark?: EntryBookmark
}

// The ↵ hint is a pseudo-element, so the button's text stays just "打开".
const openButtonClass =
  "rounded-lg pr-2.5 pl-3 after:rounded after:border after:border-current/45 after:px-1 after:text-[11px] after:leading-[15px] after:opacity-80 after:content-['↵']"

/**
 * The row a search selects first: an entry matching on its own fields, or,
 * for one found through a bookmark, that bookmark.
 */
function firstMatch(visible: readonly VaultEntry[], matching: ReadonlySet<string>, query: string): Selection | null {
  for (const entry of visible) {
    if (textMatches([entry.title, entry.url, ...entry.extraHosts], query)) return {entryId: entry.id}
    const bookmark = entry.bookmarks.find((b) => matching.has(b.id))
    if (bookmark) return {entryId: entry.id, bookmarkId: bookmark.id}
  }
  return visible[0] ? {entryId: visible[0].id} : null
}

export function VaultList({
  entries,
  notice,
  skipCoverNotice,
  onSkipCoverNotice,
  onOpen,
  onEdit,
  onTogglePause,
  onAddCurrent,
  onAddManual,
  onSettings,
  onLock
}: {
  entries: VaultEntry[]
  notice?: React.ReactNode
  skipCoverNotice: boolean
  onSkipCoverNotice: (skip: boolean) => Promise<void>
  /** Opens the entry's main URL, or `bookmark` when given. */
  onOpen: (entry: VaultEntry, bookmark?: EntryBookmark) => void
  onEdit: (entry: VaultEntry) => void
  /** Pauses an active entry or resumes a paused one. */
  onTogglePause: (entry: VaultEntry) => void
  onAddCurrent: () => void
  onAddManual: () => void
  onSettings: () => void
  onLock: () => void
}) {
  const [query, setQuery] = useState('')
  /** The row picked by click or arrow keys: an entry, or one of its bookmarks. */
  const [picked, setPicked] = useState<Selection | null>(null)
  // The header toggle's prefs and `turnOn`, while the sheet before turning on is open.
  const [coverNotice, setCoverNotice] = useState<{mute: boolean; granted: boolean; turnOn: () => void} | null>(null)
  // "Don't show again" counts only once access is granted (without it, the tick
  // is stored before the prompt is answered; see CoverNotice). Until access is
  // known, turning on waits: the toggle is disabled while off.
  const access = usePageAccess()
  const showCoverNotice = !skipCoverNotice || access !== true
  const visible = useMemo(() => searchEntries(entries, query), [entries, query])
  const searching = query.trim() !== ''
  // While searching, entries open up to show the bookmarks that match.
  const matching = useMemo(
    () => new Set(searching ? visible.flatMap((e) => e.bookmarks.filter((b) => textMatches([b.title, b.url], query)).map((b) => b.id)) : []),
    [visible, searching, query]
  )
  // Opening a site is never a single click: a stray click on a shared screen
  // must not load it. A click (or the arrow keys) only selects a row; its
  // "Open" button or Enter opens it. While searching, the first match is
  // selected (an entry, or the bookmark that matched), so Enter opens exactly
  // the row that is highlighted.
  const selection = (picked && visible.some((e) => e.id === picked.entryId) ? picked : null) ?? (searching ? firstMatch(visible, matching, query) : null)
  const selected = visible.find((e) => e.id === selection?.entryId)
  const selectedBookmark = selection?.bookmarkId ? selected?.bookmarks.find((b) => b.id === selection.bookmarkId) : undefined
  // The selected entry shows its bookmarks under it, like a folder.
  const rows = visible.flatMap((entry) => {
    const open = entry.id === selected?.id || entry.bookmarks.some((b) => matching.has(b.id))
    return [{entry}, ...(open ? entry.bookmarks.map((bookmark) => ({entry, bookmark})) : [])] as Row[]
  })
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
  }, [selected, selectedBookmark])

  function moveSelection(step: 1 | -1) {
    if (rows.length === 0) return
    const at = selected ? rows.findIndex((r) => r.entry === selected && r.bookmark === selectedBookmark) : -1
    const next = at === -1 ? (step === 1 ? 0 : rows.length - 1) : (at + step + rows.length) % rows.length
    const row = rows[next]!
    setPicked({entryId: row.entry.id, bookmarkId: row.bookmark?.id})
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
              <span className="bg-track text-subtle-foreground rounded-full px-2 py-px text-xs font-medium">{entries.length}</span>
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
        {notice}
        {entries.length > 0 && (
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
                  setPicked(null)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault()
                    moveSelection(e.key === 'ArrowDown' ? 1 : -1)
                  } else if (e.key === 'Enter' && !e.nativeEvent.isComposing && selected) {
                    // isComposing: Enter that confirms an IME candidate must not open anything.
                    e.preventDefault()
                    onOpen(selected, selectedBookmark)
                  }
                }}
              />
            </label>
          </div>
        )}
        <ul ref={listRef} className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2">
          {entries.length === 0 && <li className="text-muted-foreground px-6 py-8 text-center text-[13px] leading-relaxed">{t('vaultEmpty')}</li>}
          {entries.length > 0 && visible.length === 0 && (
            <li className="text-muted-foreground p-6 text-center text-[13px]">{t('noMatches')}</li>
          )}
          {rows.map(({entry, bookmark}) => {
            if (bookmark) {
              const isSelected = bookmark === selectedBookmark
              return (
                <li
                  key={`${entry.id} ${bookmark.id}`}
                  aria-current={isSelected || undefined}
                  className={cn(
                    'flex h-10 shrink-0 items-center gap-1 rounded-[10px] pr-1.5 pl-7',
                    isSelected ? 'bg-accent text-accent-foreground shadow-[inset_0_0_0_1px_var(--accent-line)]' : 'hover:bg-muted'
                  )}
                >
                  <button
                    type="button"
                    className={cn(
                      'focus-visible:ring-ring/50 flex h-full min-w-0 flex-1 items-center gap-2 rounded-[10px] px-2 text-left outline-none focus-visible:ring-2',
                      entry.paused && '*:opacity-50'
                    )}
                    onClick={(e) => {
                      setPicked({entryId: entry.id, bookmarkId: bookmark.id})
                      if (e.detail > 0) searchRef.current?.focus()
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && isSelected) {
                        e.preventDefault()
                        onOpen(entry, bookmark)
                      }
                    }}
                  >
                    {/* Like the entries: the title only, never the URL. */}
                    <Bookmark className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
                    <span className={cn('min-w-0 flex-1 truncate text-[13px]', isSelected && 'font-medium')}>
                      {bookmark.title || t('untitledEntry')}
                    </span>
                  </button>
                  {isSelected && (
                    <Button size="sm" className={openButtonClass} onClick={() => onOpen(entry, bookmark)}>
                      {t('vaultOpen')}
                    </Button>
                  )}
                </li>
              )
            }
            const isSelected = entry.id === selected?.id && !selectedBookmark
            const count = entry.bookmarks.length
            return (
              <li
                key={entry.id}
                aria-current={isSelected || undefined}
                className={cn(
                  'group flex h-12 shrink-0 items-center gap-1 rounded-[10px] pr-1.5',
                  isSelected ? 'bg-accent text-accent-foreground shadow-[inset_0_0_0_1px_var(--accent-line)]' : 'hover:bg-muted'
                )}
              >
                <button
                  type="button"
                  className="focus-visible:ring-ring/50 flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-[10px] px-2 text-left outline-none focus-visible:ring-2"
                  aria-expanded={count > 0 ? entry.id === selected?.id || entry.bookmarks.some((b) => matching.has(b.id)) : undefined}
                  onClick={(e) => {
                    setPicked({entryId: entry.id})
                    // A mouse click hands focus back to the search box, where ↑↓ and ↵
                    // work (detail 0 = a keyboard "click": keep focus on the row).
                    if (e.detail > 0) searchRef.current?.focus()
                  }}
                  onKeyDown={(e) => {
                    // A row reached with Tab: the first Enter selects it, the next opens it.
                    if (e.key === 'Enter' && isSelected) {
                      e.preventDefault()
                      onOpen(entry)
                    }
                  }}
                >
                  {/* Title only: some domains are revealing on their own, so the
                      list never shows the URL or the extra hosts, not even in a tooltip. */}
                  <span className={cn('contents', entry.paused && '*:opacity-50')}>
                    <SiteAvatar text={entryTitle(entry)} icon={entry.icon} />
                    <span className={cn('min-w-0 flex-1 truncate text-sm', isSelected && 'font-medium')}>{entryTitle(entry)}</span>
                  </span>
                  {count > 0 && (
                    <span
                      className={cn('flex shrink-0 items-center gap-0.5 text-[11px]', isSelected ? 'opacity-80' : 'text-muted-foreground')}
                      title={t('entryBookmarks', String(count))}
                    >
                      <Bookmark className="size-3" aria-hidden />
                      <span aria-hidden>{count}</span>
                      <span className="sr-only">{t('entryBookmarks', String(count))}</span>
                    </span>
                  )}
                  {entry.paused && (
                    <span className="bg-track text-subtle-foreground shrink-0 rounded-full px-2 py-px text-[11px]">{t('entryPaused')}</span>
                  )}
                </button>
                {/* Always shown on a paused row, so it is clear how to resume. */}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className={cn(
                    'rounded-lg',
                    isSelected
                      ? 'hover:bg-accent-line/60 text-accent-foreground'
                      : !entry.paused && 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                  )}
                  onClick={() => onTogglePause(entry)}
                  aria-label={t(entry.paused ? 'resumeEntry' : 'pauseEntry')}
                  title={t(entry.paused ? 'resumeEntry' : 'pauseEntry')}
                >
                  {entry.paused ? <Play /> : <Pause />}
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className={cn('rounded-lg', isSelected ? 'hover:bg-accent-line/60 text-accent-foreground' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100')}
                  onClick={() => onEdit(entry)}
                  aria-label={t('edit')}
                  title={t('edit')}
                >
                  <Pencil />
                </Button>
                {isSelected && (
                  <Button size="sm" className={openButtonClass} onClick={() => onOpen(entry)}>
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
