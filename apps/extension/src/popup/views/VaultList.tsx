import {useEffect, useMemo, useRef, useState} from 'react'
import {AppWindow, Eye, Lock, Pause, Pencil, Play, Plus, Search, SlidersHorizontal} from 'lucide-react'
import {searchEntries, siteGroups, visibleEntries, type ListView, type VaultEntry, type VaultSettings} from '@nightstand/core'
import {cn} from 'cn'
import {Button} from '@/components/ui/button'
import {Label} from '@/components/ui/label'
import {Switch} from '@/components/ui/switch'
import {t} from '@/platform/i18n'
import {SiteAvatar} from '../components/Avatar'
import {CoverNotice} from '../components/CoverNotice'
import {CoverToggle} from '../components/CoverToggle'
import {Header} from '../components/Header'
import {buttonClass, outlineButtonClass} from '../components/styles'
import {usePageAccess} from '../prefs'
import {entryTitle} from '../title'

export function VaultList({
  entries,
  listView,
  showRules,
  onChangeView,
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
  /** Flat, or grouped by site (see `siteGroups`). */
  listView: ListView
  /** Rule-only entries are listed too. */
  showRules: boolean
  onChangeView: (patch: Pick<VaultSettings, 'listView' | 'showRules'>) => Promise<void>
  notice?: React.ReactNode
  skipCoverNotice: boolean
  onSkipCoverNotice: (skip: boolean) => Promise<void>
  onOpen: (entry: VaultEntry) => void
  onEdit: (entry: VaultEntry) => void
  /** Pauses an active entry's site or resumes a paused one's. */
  onTogglePause: (entry: VaultEntry) => void
  onAddCurrent: () => void
  onAddManual: () => void
  onSettings: () => void
  onLock: () => void
}) {
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [viewOpen, setViewOpen] = useState(false)
  // Group headers whose domain the user clicked to show; only until the popup closes.
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set())
  // The header toggle's prefs and `turnOn`, while the sheet before turning on is open.
  const [coverNotice, setCoverNotice] = useState<{mute: boolean; granted: boolean; turnOn: () => void} | null>(null)
  // "Don't show again" counts only once access is granted (without it, the tick
  // is stored before the prompt is answered; see CoverNotice). Until access is
  // known, turning on waits: the toggle is disabled while off.
  const access = usePageAccess()
  const showCoverNotice = !skipCoverNotice || access !== true
  const shown = useMemo(() => visibleEntries(entries, showRules), [entries, showRules])
  // Grouped like the whole vault (hidden rules included), so a group here is
  // exactly what its pause button pauses.
  const groups = useMemo(
    () => (listView === 'site' ? siteGroups(searchEntries(shown, query), entries) : null),
    [listView, shown, query, entries]
  )
  // In display order, for the arrow keys.
  const visible = useMemo(() => (groups ? groups.flatMap((g) => g.entries) : searchEntries(shown, query)), [groups, shown, query])
  // Opening a site is never a single click: a stray click on a shared screen
  // must not load it. A click (or the arrow keys) only selects a row; its
  // "Open" button or Enter opens it. While searching, the first match is
  // selected, so Enter opens exactly the row that is highlighted.
  const selected = visible.find((e) => e.id === selectedId) ?? (query.trim() ? visible[0] : undefined)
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

  function row(entry: VaultEntry) {
    const isSelected = entry.id === selected?.id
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
          onClick={(e) => {
            setSelectedId(entry.id)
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
          {/* Title only: some domains are revealing on their own, so a row
              never shows its URL, not even in a tooltip. */}
          <span className={cn('contents', entry.paused && '*:opacity-50')}>
            <SiteAvatar text={entryTitle(entry)} icon={entry.icon} />
            <span className={cn('min-w-0 flex-1 truncate text-sm', isSelected && 'font-medium')}>{entryTitle(entry)}</span>
          </span>
          {entry.rule && (
            <span className="bg-track text-subtle-foreground shrink-0 rounded-full px-2 py-px text-[11px]">{t('entryRule')}</span>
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
          // The ↵ hint is a pseudo-element, so the button's text stays just "打开".
          <Button size="sm" className="rounded-lg pr-2.5 pl-3 after:rounded after:border after:border-current/45 after:px-1 after:text-[11px] after:leading-[15px] after:opacity-80 after:content-['↵']" onClick={() => onOpen(entry)}>
            {t('vaultOpen')}
          </Button>
        )}
      </li>
    )
  }

  function moveSelection(step: 1 | -1) {
    if (visible.length === 0) return
    const at = selected ? visible.indexOf(selected) : -1
    const next = at === -1 ? (step === 1 ? 0 : visible.length - 1) : (at + step + visible.length) % visible.length
    setSelectedId(visible[next]!.id)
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
              <span className="bg-track text-subtle-foreground rounded-full px-2 py-px text-xs font-medium">{shown.length}</span>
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
                className={cn('text-subtle-foreground rounded-[10px]', viewOpen && 'bg-muted')}
                onClick={() => setViewOpen((open) => !open)}
                aria-expanded={viewOpen}
                aria-controls="list-view"
                aria-label={t('listViewTitle')}
                title={t('listViewTitle')}
              >
                <Eye />
              </Button>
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
        {viewOpen && (
          <section id="list-view" aria-label={t('listViewTitle')} className="panel divide-line mx-3 mb-2 grid grid-cols-1 divide-y">
            <ViewSwitch checked={listView === 'site'} onChange={(on) => void onChangeView({listView: on ? 'site' : 'flat'})}>
              {t('listViewBySite')}
            </ViewSwitch>
            <ViewSwitch checked={showRules} onChange={(on) => void onChangeView({showRules: on})}>
              {t('listViewShowRules')}
            </ViewSwitch>
          </section>
        )}
        {notice}
        {shown.length > 0 && (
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
                  setSelectedId(null)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault()
                    moveSelection(e.key === 'ArrowDown' ? 1 : -1)
                  } else if (e.key === 'Enter' && !e.nativeEvent.isComposing && selected) {
                    // isComposing: Enter that confirms an IME candidate must not open anything.
                    e.preventDefault()
                    onOpen(selected)
                  }
                }}
              />
            </label>
          </div>
        )}
        <ul ref={listRef} className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2">
          {shown.length === 0 && (
            <li className="text-muted-foreground px-6 py-8 text-center text-[13px] leading-relaxed">
              {/* Only hidden rules left (e.g. a bookmark kept as a rule): not "empty", since they still protect. */}
              {entries.length > 0 ? t('vaultOnlyRules', String(entries.length)) : t('vaultEmpty')}
            </li>
          )}
          {shown.length > 0 && visible.length === 0 && (
            <li className="text-muted-foreground p-6 text-center text-[13px]">{t('noMatches')}</li>
          )}
          {groups
            ? groups.map((group) => (
                <li key={group.key} className="flex shrink-0 flex-col gap-0.5">
                  {/* The domain, and its icon or initial, stay blurred until
                      clicked (not on hover or focus, which a pointer or Tab
                      passing by would trigger): the list is on screen while
                      sharing it, and some domains are revealing on their own. */}
                  <button
                    type="button"
                    aria-pressed={revealed.has(group.key)}
                    aria-label={revealed.has(group.key) ? undefined : t('groupReveal')}
                    title={revealed.has(group.key) ? undefined : t('groupReveal')}
                    onClick={() =>
                      setRevealed((current) => {
                        const next = new Set(current)
                        if (!next.delete(group.key)) next.add(group.key)
                        return next
                      })
                    }
                    className="focus-visible:ring-ring/50 flex h-8 items-center gap-2 rounded-lg px-2 pt-1 text-left outline-none focus-visible:ring-2"
                  >
                    <span
                      aria-hidden={!revealed.has(group.key) || undefined}
                      className={cn('flex min-w-0 flex-1 items-center gap-2 transition-[filter]', !revealed.has(group.key) && 'blur-[4px]')}
                    >
                      <SiteAvatar text={group.key} icon={group.entries.find((e) => e.icon)?.icon} />
                      <span className="text-subtle-foreground min-w-0 flex-1 truncate text-xs font-semibold">{group.key}</span>
                    </span>
                  </button>
                  <ul className="flex flex-col gap-0.5 pl-4">{group.entries.map(row)}</ul>
                </li>
              ))
            : visible.map(row)}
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

function ViewSwitch({checked, onChange, children}: {checked: boolean; onChange: (on: boolean) => void; children: React.ReactNode}) {
  return (
    <Label className="flex min-h-11 items-center justify-between gap-3 px-3 text-[13px] font-normal">
      {children}
      <Switch checked={checked} onCheckedChange={onChange} />
    </Label>
  )
}
