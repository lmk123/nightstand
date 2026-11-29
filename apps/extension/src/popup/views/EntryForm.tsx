import {useState} from 'react'
import {ChevronDown, ChevronUp, EyeOff, RefreshCw, Trash2, X} from 'lucide-react'
import {cn} from 'cn'
import {
  addBookmark,
  bookmarksOutOfScope,
  bookmarkTargets,
  createEntry,
  editEntry,
  findDuplicate,
  hostOf,
  isCoreError,
  isUntitled,
  moveEntryUrl,
  parseExtraHosts,
  parseUserUrl,
  type EntryBookmark,
  type EntryInput,
  type MatchMode,
  type Prefs,
  type VaultEntry,
  widensScope
} from '@nightstand/core'
import {Button} from '@/components/ui/button'
import {Checkbox} from '@/components/ui/checkbox'
import {Input} from '@/components/ui/input'
import {Label} from '@/components/ui/label'
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select'
import {Textarea} from '@/components/ui/textarea'
import {findBookmarksFor} from '@/platform/bookmarks'
import {countHistoryFor} from '@/platform/history'
import {t} from '@/platform/i18n'
import {loadPrefs} from '@/platform/storage'
import {ChoiceCards} from '../components/ChoiceCards'
import {Field} from '../components/Field'
import {Header} from '../components/Header'
import {buttonClass, fieldClass, mainButtonClass, outlineButtonClass} from '../components/styles'
import {HelpLink} from '../help'
import {entryTitle} from '../title'

/** A new entry created now (kept out of the component, which the React compiler checks for purity). */
function newEntry(input: EntryInput): VaultEntry {
  return createEntry(input, Date.now())
}

/**
 * Short add/edit form. Unsaved changes are simply dropped when the popup
 * closes — drafts are never persisted (that would put plaintext on disk).
 *
 * Adding is the one way to save a page: a URL an entry already covers is
 * saved into that entry (its new main URL, or a bookmark) by default, or, if
 * the user picks it, as a separate entry that can be paused on its own (two
 * accounts of one site). Editing only renames or deletes bookmarks.
 *
 * Saving wipes the entry's existing history and deletes its bookmarks right
 * away, so unless the user opted out, "save" first shows a notice with what
 * exactly will be deleted, and it has to be confirmed.
 */
export function EntryForm({
  entries,
  editing,
  prefill,
  skipNotice,
  onSave,
  onSaveInto,
  onDelete,
  onCancel
}: {
  entries: VaultEntry[]
  editing?: VaultEntry
  prefill?: EntryInput
  /** The user ticked "don't show again" on the save notice earlier. */
  skipNotice: boolean
  /** `skipNoticeFromNow`: the user just ticked "don't show again". */
  onSave: (entry: VaultEntry, isNew: boolean, skipNoticeFromNow: boolean) => Promise<void>
  /** An existing entry with a new main URL or bookmark: what it protects is unchanged. */
  onSaveInto: (entry: VaultEntry) => Promise<void>
  onDelete: (entry: VaultEntry) => Promise<void>
  onCancel: () => void
}) {
  const initial = editing ?? prefill
  const [url, setUrl] = useState(initial?.url ?? '')
  const [title, setTitle] = useState(editing && isUntitled(editing) ? '' : (initial?.title ?? ''))
  const [matchMode, setMatchMode] = useState<MatchMode>(initial?.matchMode ?? 'site')
  const [extraHosts, setExtraHosts] = useState((initial?.extraHosts ?? []).join('\n'))
  const [extraOpen, setExtraOpen] = useState(false)
  const [extraError, setExtraError] = useState<string | null>(null)
  const [bookmarks, setBookmarks] = useState<EntryBookmark[]>(editing?.bookmarks ?? [])
  /** The bookmarks the edited scope would leave uncovered, after a save was refused. */
  const [outOfScope, setOutOfScope] = useState<Set<string> | null>(null)
  /** For a URL an entry covers: its new main URL, a bookmark, or a separate entry after all (to pause on its own). */
  const [saveAs, setSaveAs] = useState<'main' | 'bookmark' | 'new'>('main')
  const [targetId, setTargetId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [busy, setBusy] = useState(false)
  /** Validated entry waiting for the user to confirm the notice, with what saving it deletes. */
  const [pending, setPending] = useState<{entry: VaultEntry; history: number; bookmarks: number; prefs: Prefs} | null>(null)
  const [dontShowAgain, setDontShowAgain] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const parsedUrl = parseUserUrl(url)
  // Adding a page of a site already in the list: saved into that entry.
  const targets = editing || !parsedUrl ? [] : bookmarkTargets(entries, parsedUrl.href)
  const target = targets.find((e) => e.id === targetId) ?? targets[0]

  async function save(entry: VaultEntry, skipNoticeFromNow: boolean, into = false) {
    setBusy(true)
    setSaveFailed(false)
    try {
      await (into ? onSaveInto(entry) : onSave(entry, !editing, skipNoticeFromNow))
    } catch (e) {
      // Nothing was protected: say so instead of leaving the form as it was.
      console.error(e)
      setPending(null)
      setSaveFailed(true)
    } finally {
      setBusy(false)
    }
  }

  async function submitInto(into: VaultEntry) {
    let entry: VaultEntry
    try {
      entry = saveAs === 'main' ? moveEntryUrl(into, url) : addBookmark(into, {url, title})
    } catch (e) {
      if (isCoreError(e, 'invalid-url')) return setError(t('errInvalidUrl'))
      throw e
    }
    // A new main URL on another subdomain may be another entry's own.
    const duplicate = saveAs === 'main' ? findDuplicate(entries, entry, into.id) : undefined
    if (duplicate) return setError(t(duplicate.paused ? 'errDuplicatePaused' : 'errDuplicate', entryTitle(duplicate)))
    return save(entry, false, true)
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setOutOfScope(null)
    if (target && saveAs !== 'new') return submitInto(target)
    const extra = parseExtraHosts(extraHosts)
    if (extra.invalid.length > 0) {
      setExtraOpen(true)
      return setExtraError(t('errExtraHost', extra.invalid.join(' ')))
    }
    // The entry's own host would be dropped without a word (it is covered
    // anyway), which reads as "saved, then lost" — e.g. a page URL pasted
    // here to keep it: say so instead.
    const ownHost = matchMode === 'site' && parsedUrl ? hostOf(parsedUrl.href) : null
    if (ownHost && extra.hosts.includes(ownHost)) {
      setExtraOpen(true)
      return setExtraError(t('errExtraHostOwn', ownHost))
    }
    const input: EntryInput = {url, title, matchMode, extraHosts: extra.hosts, ...(editing ? {bookmarks} : {})}
    let entry: VaultEntry
    try {
      entry = editing ? editEntry(editing, input) : newEntry(input)
    } catch (e) {
      if (isCoreError(e, 'invalid-url')) return setError(t('errInvalidUrl'))
      if (isCoreError(e, 'bookmark-out-of-scope') && parsedUrl) {
        const outside = bookmarksOutOfScope({url: parsedUrl.href, matchMode, extraHosts: extra.hosts}, bookmarks)
        return setOutOfScope(new Set(outside.map((b) => b.id)))
      }
      throw e
    }
    const duplicate = findDuplicate(entries, entry, editing?.id)
    if (duplicate) return setError(t(duplicate.paused ? 'errDuplicatePaused' : 'errDuplicate', entryTitle(duplicate)))
    // A paused entry deletes nothing when saved (see `onSave`), so there is
    // nothing to announce. As the vault has it now, not as it was when the
    // form opened: a pause or resume may have landed since.
    const paused = editing !== undefined && entries.find((e) => e.id === editing.id)?.paused === true
    if (skipNotice || paused) return save(entry, false)
    setBusy(true)
    let history: number
    let browserBookmarks: number
    let prefs: Prefs
    try {
      ;[history, browserBookmarks, prefs] = await Promise.all([
        countHistoryFor(entry),
        findBookmarksFor(entry).then((found) => found.length),
        loadPrefs()
      ])
    } finally {
      setBusy(false)
    }
    // A new site / URL / extra host always gets the notice (it also explains
    // that future visits are cleaned). Editing only the title asks only when
    // something is there to delete, e.g. a bookmark added since.
    if (!widensScope(editing, entry) && history === 0 && browserBookmarks === 0) return save(entry, false)
    setDontShowAgain(false)
    setPending({entry, history, bookmarks: browserBookmarks, prefs})
  }

  const titleField = (
    <Field label={t('fieldTitle')} htmlFor="title">
      <Input
        id="title"
        className={fieldClass}
        autoFocus={!!initial?.url}
        placeholder={t('untitledEntry')}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
    </Field>
  )

  return (
    <div className={cn('relative flex flex-col', pending && 'min-h-[460px]')}>
      <Header title={editing ? t('entryEditTitle') : t('entryAddTitle')} onBack={onCancel} />
      <form className="flex flex-col" onSubmit={submit}>
        {/* Locked while the notice is up, so the confirmed entry is what was shown. */}
        <fieldset disabled={!!pending} className="flex min-w-0 flex-col gap-4 p-4">
          <Field label={t('fieldUrl')} htmlFor="url" error={error}>
            <Input
              id="url"
              className={fieldClass}
              autoFocus={!initial?.url}
              spellCheck={false}
              aria-invalid={error ? true : undefined}
              value={url}
              onChange={(e) => {
                setUrl(e.target.value)
                setError(null)
              }}
              placeholder="example.com"
            />
          </Field>
          {target && (
            <>
              {targets.length > 1 && saveAs !== 'new' ? (
                <Field label={t('fieldSaveInto')} htmlFor="save-into" hint={t('saveIntoHint', entryTitle(target))}>
                  <NativeSelect id="save-into" className="w-full" value={target.id} onChange={(e) => setTargetId(e.target.value)}>
                    {targets.map((e) => (
                      <NativeSelectOption key={e.id} value={e.id}>
                        {entryTitle(e)}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
              ) : (
                <p role="status" className="bg-accent text-accent-foreground rounded-[10px] p-3 text-xs leading-relaxed">
                  {t('saveIntoHint', entryTitle(target))}
                </p>
              )}
              <Field label={t('fieldSaveAs')}>
                <ChoiceCards
                  value={saveAs}
                  onChange={setSaveAs}
                  options={[
                    {value: 'main', label: t('saveAsMain')},
                    {value: 'bookmark', label: t('saveAsBookmark')},
                    {value: 'new', label: t('saveAsNew')}
                  ]}
                />
              </Field>
              {saveAs === 'bookmark' && titleField}
            </>
          )}
          {(!target || saveAs === 'new') && (
            <>
              {titleField}
              <Field label={t('fieldMatchMode')}>
                <ChoiceCards
                  value={matchMode}
                  onChange={setMatchMode}
                  options={[
                    {value: 'site', label: t('matchSite')},
                    {value: 'exact', label: t('matchExact')}
                  ]}
                />
                <HelpLink topic="matchMode" label="faqMatchLink" />
              </Field>
              <div className="panel grid grid-cols-1">
                <button
                  type="button"
                  className="focus-visible:ring-ring/50 flex min-h-11 items-center justify-between rounded-xl px-3 text-left text-[13px] font-medium outline-none focus-visible:ring-2"
                  aria-expanded={extraOpen}
                  aria-controls="extra-hosts"
                  onClick={() => setExtraOpen((open) => !open)}
                >
                  {t('fieldExtraHosts', String(parseExtraHosts(extraHosts).hosts.length))}
                  {extraOpen ? (
                    <ChevronUp className="text-muted-foreground size-4" aria-hidden />
                  ) : (
                    <ChevronDown className="text-muted-foreground size-4" aria-hidden />
                  )}
                </button>
                {extraOpen && (
                  <div className="grid grid-cols-1 gap-2 px-3 pb-3">
                    <Textarea
                      id="extra-hosts"
                      aria-label={t('fieldExtraHosts', String(parseExtraHosts(extraHosts).hosts.length))}
                      rows={3}
                      spellCheck={false}
                      className="bg-background dark:bg-background rounded-lg px-3 font-mono text-xs leading-relaxed md:text-xs"
                      placeholder={'video.example.net\npay.example.org'}
                      aria-invalid={extraError ? true : undefined}
                      value={extraHosts}
                      onChange={(e) => {
                        setExtraHosts(e.target.value)
                        setExtraError(null)
                      }}
                    />
                    {extraError ? (
                      <p className="text-destructive text-xs">{extraError}</p>
                    ) : (
                      <p className="text-muted-foreground text-xs leading-relaxed">{t('fieldExtraHostsHint')}</p>
                    )}
                  </div>
                )}
              </div>
              <div className="-mt-2">
                <HelpLink topic="extraHosts" label="faqExtraLink" />
              </div>
            </>
          )}
          {editing && editing.bookmarks.length > 0 && (
            <div className="panel grid grid-cols-1 gap-2 p-3">
              <p className="text-[13px] font-medium">{t('fieldBookmarks', String(bookmarks.length))}</p>
              {bookmarks.length > 0 && (
                <ul className="grid grid-cols-1 gap-2">
                  {bookmarks.map((bookmark) => (
                    <li key={bookmark.id} className="flex items-start gap-1">
                      <div className="grid min-w-0 flex-1 grid-cols-1 gap-1">
                        <Input
                          aria-label={t('fieldTitle')}
                          className="bg-background dark:bg-background h-9 rounded-lg px-3 text-[13px] md:text-[13px]"
                          placeholder={t('untitledEntry')}
                          aria-invalid={outOfScope?.has(bookmark.id) || undefined}
                          value={bookmark.title}
                          onChange={(e) => {
                            const value = e.target.value
                            setBookmarks((list) => list.map((b) => (b.id === bookmark.id ? {...b, title: value} : b)))
                          }}
                        />
                        <span className="text-muted-foreground truncate px-1 font-mono text-[11px]">{bookmark.url}</span>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="mt-0.5 rounded-lg"
                        aria-label={t('deleteBookmark')}
                        title={t('deleteBookmark')}
                        onClick={() => {
                          setBookmarks((list) => list.filter((b) => b.id !== bookmark.id))
                          setOutOfScope((ids) => {
                            if (!ids) return ids
                            const rest = new Set(ids)
                            rest.delete(bookmark.id)
                            return rest.size > 0 ? rest : null
                          })
                        }}
                      >
                        <X />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              {outOfScope ? (
                <p className="text-destructive text-xs leading-relaxed">{t('errBookmarkScope', String(outOfScope.size))}</p>
              ) : (
                <p className="text-muted-foreground text-xs leading-relaxed">{t('fieldBookmarksHint')}</p>
              )}
            </div>
          )}
        </fieldset>
        {saveFailed && (
          <p role="alert" className="text-destructive px-4 pb-3 text-xs">
            {t('errSaveFailed')}
          </p>
        )}
        <footer className="border-line flex items-center gap-2 border-t p-3">
          {editing &&
            (confirmingDelete ? (
              <Button
                type="button"
                variant="destructive"
                className={buttonClass}
                onClick={() =>
                  onDelete(editing).catch((e: unknown) => {
                    console.error(e)
                    setSaveFailed(true)
                  })
                }
              >
                <Trash2 />
                {t('confirmDelete')}
              </Button>
            ) : (
              <Button
                type="button"
                variant="ghost"
                className={cn(buttonClass, 'text-destructive hover:text-destructive px-3')}
                onClick={() => setConfirmingDelete(true)}
              >
                <Trash2 />
                {t('delete')}
              </Button>
            ))}
          <span className="flex-1" />
          <Button type="button" variant="outline" className={cn(buttonClass, outlineButtonClass)} onClick={onCancel}>
            {t('cancel')}
          </Button>
          <Button type="submit" className={cn(buttonClass, 'px-5')} disabled={busy || !url.trim() || !!pending}>
            {t('save')}
          </Button>
        </footer>
      </form>
      {pending && (
        <>
          <div aria-hidden className="bg-scrim absolute inset-0" onClick={() => !busy && setPending(null)} />
          <section
            role="alertdialog"
            aria-labelledby="save-notice-title"
            className="bg-card absolute inset-x-0 bottom-0 grid grid-cols-1 max-h-full gap-3.5 overflow-y-auto rounded-t-[18px] px-4 pt-2.5 pb-4 shadow-[0_-8px_24px_rgb(0_0_0/0.14)]"
          >
            <span aria-hidden className="bg-input h-1 w-9 justify-self-center rounded-full" />
            <h2 id="save-notice-title" className="text-base font-semibold">
              {t('saveNoticeTitle')}
            </h2>
            <p className="text-subtle-foreground text-[13px] leading-relaxed">
              {/* No domains here: some are revealing on their own. */}
              {pending.entry.extraHosts.length > 0
                ? t(
                    pending.entry.matchMode === 'site' ? 'saveNoticeSiteExtra' : 'saveNoticeExactExtra',
                    String(pending.entry.extraHosts.length)
                  )
                : t(pending.entry.matchMode === 'site' ? 'saveNoticeSite' : 'saveNoticeExact')}
            </p>
            <ul className="grid grid-cols-2 gap-2">
              <li className="bg-muted rounded-xl p-3 text-[12.5px] leading-snug">{t('saveNoticeHistory', String(pending.history))}</li>
              <li className="bg-muted rounded-xl p-3 text-[12.5px] leading-snug">{t('saveNoticeBookmarks', String(pending.bookmarks))}</li>
            </ul>
            {/* The ongoing clean-up is the feature itself: keep it out of the small print. */}
            <p className="text-foreground flex items-start gap-2 text-[13px] leading-snug font-semibold">
              <RefreshCw className="mt-0.5 size-3.5 shrink-0" strokeWidth={2.5} aria-hidden />
              {t('saveNoticeAutoClean')}
            </p>
            {/* So the first covered page isn't a surprise: only for pages not protected before, and only when the cover is on. */}
            {pending.prefs.cover && widensScope(editing, pending.entry) && (
              <p className="text-foreground flex items-start gap-2 text-[13px] leading-snug font-semibold">
                <EyeOff className="mt-0.5 size-3.5 shrink-0" strokeWidth={2.5} aria-hidden />
                {t(pending.prefs.mute ? 'saveNoticeCoverMute' : 'saveNoticeCover')}
              </p>
            )}
            <p className="text-muted-foreground text-xs leading-relaxed">{t('saveNoticeEffects')}</p>
            <Label className="text-subtle-foreground flex min-h-8 items-center gap-2 text-[13px] font-normal">
              <Checkbox checked={dontShowAgain} onCheckedChange={(v) => setDontShowAgain(v === true)} />
              {t('saveNoticeSkip')}
            </Label>
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant="outline"
                className={cn(mainButtonClass, outlineButtonClass)}
                disabled={busy}
                onClick={() => setPending(null)}
              >
                {t('saveNoticeBack')}
              </Button>
              <Button type="button" className={mainButtonClass} autoFocus disabled={busy} onClick={() => save(pending.entry, dontShowAgain)}>
                {t('saveNoticeConfirm')}
              </Button>
            </div>
          </section>
        </>
      )}
    </div>
  )
}
