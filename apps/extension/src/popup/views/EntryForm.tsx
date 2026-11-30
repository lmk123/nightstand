import {useState} from 'react'
import {EyeOff, RefreshCw, Trash2} from 'lucide-react'
import {cn} from 'cn'
import {
  coveredByOtherEntries,
  createEntry,
  editEntry,
  findDuplicate,
  hostOf,
  isCoreError,
  isUntitled,
  joinsPausedGroup,
  normalizeExactUrl,
  protectsNew,
  type EntryInput,
  type Prefs,
  type VaultEntry
} from '@nightstand/core'
import {Button} from '@/components/ui/button'
import {Checkbox} from '@/components/ui/checkbox'
import {Input} from '@/components/ui/input'
import {Label} from '@/components/ui/label'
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

/** Do both URLs have the same (normalized) host? */
function sameHost(a: string, b: string): boolean {
  const host = hostOf(a)
  return host !== null && host === hostOf(b)
}

/** What the form saves: a whole-site or one-address bookmark, or a rule-only entry. */
type Kind = 'site' | 'exact' | 'rule'

/**
 * Short add/edit form. Unsaved changes are simply dropped when the popup
 * closes — drafts are never persisted (that would put plaintext on disk).
 *
 * Saving wipes the entry's existing history and deletes its bookmarks right
 * away, so unless the user opted out, "save" first shows a notice with what
 * exactly will be deleted, and it has to be confirmed. Nothing to announce
 * when the vault already protects it all (another bookmark on a protected
 * site) and nothing is there to delete.
 *
 * Adding the current tab on the host of a whole-site entry offers to move
 * that entry to this address instead (reading progress), and editing a
 * whole-site entry offers the current tab's address when it is on that host.
 */
export function EntryForm({
  entries,
  editing,
  prefill,
  currentUrl,
  skipNotice,
  onSave,
  onDelete,
  onCancel
}: {
  entries: VaultEntry[]
  editing?: VaultEntry
  prefill?: EntryInput
  /** The current tab's address, when it is a web page. */
  currentUrl?: string
  /** The user ticked "don't show again" on the save notice earlier. */
  skipNotice: boolean
  /**
   * `before`: the entry as it was when this saves over one (an edit, or
   * moving an entry to the current tab); undefined for a new entry.
   * `skipNoticeFromNow`: the user just ticked "don't show again".
   */
  onSave: (entry: VaultEntry, before: VaultEntry | undefined, skipNoticeFromNow: boolean) => Promise<void>
  onDelete: (entry: VaultEntry) => Promise<void>
  onCancel: () => void
}) {
  const initial = editing ?? prefill
  const [url, setUrl] = useState(initial?.url ?? '')
  const [title, setTitle] = useState(editing && isUntitled(editing) ? '' : (initial?.title ?? ''))
  const [kind, setKind] = useState<Kind>(editing?.rule ? 'rule' : (initial?.matchMode ?? 'site'))
  const [error, setError] = useState<string | null>(null)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [busy, setBusy] = useState(false)
  /** Validated entry waiting for the user to confirm the notice, with what saving it deletes. */
  const [pending, setPending] = useState<{entry: VaultEntry; history: number; bookmarks: number; prefs: Prefs} | null>(null)
  const [dontShowAgain, setDontShowAgain] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)

  // Adding the current tab: whole-site bookmarks on its host, which could move
  // here instead. Only the same host: a whole-site entry moved to a subdomain
  // would protect just that subdomain. Not one already at this address
  // (that's a duplicate, reported on save).
  const prefillUrl = !editing ? prefill?.url : undefined
  const target = prefillUrl ? normalizeExactUrl(prefillUrl) : null
  const movable = prefillUrl
    ? entries.filter(
        (e) => !e.rule && e.matchMode === 'site' && sameHost(e.url, prefillUrl) && normalizeExactUrl(e.url) !== target
      )
    : []
  // Editing a whole-site bookmark while its host is open in the current tab
  // (same host only, as above).
  const offerCurrent =
    editing && !editing.rule && editing.matchMode === 'site' && currentUrl && sameHost(editing.url, currentUrl) &&
    normalizeExactUrl(currentUrl) !== normalizeExactUrl(url)
      ? currentUrl
      : undefined
  // Deleting the last entry that covers its scope ends that protection: say so,
  // and offer to keep a whole-site bookmark as a rule instead.
  const lastProtector = editing !== undefined && !coveredByOtherEntries(entries, editing.id)

  async function save(entry: VaultEntry, skipNoticeFromNow: boolean, before: VaultEntry | undefined = editing) {
    setBusy(true)
    setSaveFailed(false)
    try {
      await onSave(entry, before, skipNoticeFromNow)
    } catch (e) {
      // Nothing was protected: say so instead of leaving the form as it was.
      console.error(e)
      setPending(null)
      setSaveFailed(true)
    } finally {
      setBusy(false)
    }
  }

  /** Moves an existing entry to the current tab's address, keeping its title. */
  async function moveHere(entry: VaultEntry) {
    if (!prefillUrl) return
    const moved = editEntry(entry, {url: prefillUrl, title: entry.title})
    const duplicate = findDuplicate(entries, moved, entry.id)
    if (duplicate) return setError(t(duplicate.paused ? 'errDuplicatePaused' : 'errDuplicate', entryTitle(duplicate)))
    await save(moved, false, entry)
  }

  async function keepAsRule() {
    if (!editing) return
    await save(editEntry(editing, {url: editing.url, title: editing.title, rule: true}), false)
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    const input: EntryInput =
      kind === 'rule' ? {url, title, matchMode: 'site', rule: true} : {url, title, matchMode: kind, rule: false}
    let entry: VaultEntry
    try {
      entry = editing ? editEntry(editing, input) : createEntry(input, Date.now())
    } catch (e) {
      if (isCoreError(e, 'invalid-url')) return setError(t('errInvalidUrl'))
      throw e
    }
    const duplicate = findDuplicate(entries, entry, editing?.id)
    if (duplicate) return setError(t(duplicate.paused ? 'errDuplicatePaused' : 'errDuplicate', entryTitle(duplicate)))
    // A paused entry deletes nothing when saved (see `onSave`), so there is
    // nothing to announce. As the vault has it now, not as it was when the
    // form opened: a pause or resume may have landed since.
    // An entry landing on a paused site (new, or moved to another host) is
    // saved paused, so it deletes nothing either.
    const paused =
      (editing !== undefined && entries.find((e) => e.id === editing.id)?.paused === true) ||
      ((!editing || hostOf(editing.url) !== hostOf(entry.url)) && joinsPausedGroup(entries, entry.url, editing?.id))
    if (skipNotice || paused) return save(entry, false)
    setBusy(true)
    let history: number
    let bookmarks: number
    let prefs: Prefs
    try {
      ;[history, bookmarks, prefs] = await Promise.all([
        countHistoryFor(entry),
        findBookmarksFor(entry).then((found) => found.length),
        loadPrefs()
      ])
    } finally {
      setBusy(false)
    }
    // Something newly protected always gets the notice (it also explains that
    // future visits are cleaned). Otherwise it asks only when something is
    // there to delete, e.g. a bookmark added since.
    if (!protectsNew(entries, entry, editing) && history === 0 && bookmarks === 0) return save(entry, false)
    setDontShowAgain(false)
    setPending({entry, history, bookmarks, prefs})
  }

  return (
    <div className={cn('relative flex flex-col', pending && 'min-h-[460px]')}>
      <Header title={editing ? t('entryEditTitle') : t('entryAddTitle')} onBack={onCancel} />
      <form className="flex flex-col" onSubmit={submit}>
        {/* Locked while the notice is up, so the confirmed entry is what was shown. */}
        <fieldset disabled={!!pending || busy} className="flex min-w-0 flex-col gap-4 p-4">
          {movable.length > 0 && (
            <section aria-labelledby="move-here-title" className="bg-accent text-accent-foreground grid grid-cols-1 gap-2 rounded-[10px] p-3">
              <p id="move-here-title" className="text-xs leading-relaxed">
                {t('moveHereHint')}
              </p>
              {movable.map((entry) => (
                <Button
                  key={entry.id}
                  type="button"
                  variant="outline"
                  className={cn(buttonClass, outlineButtonClass, 'h-auto min-h-10 justify-start py-2 text-left whitespace-normal')}
                  onClick={() => void moveHere(entry)}
                >
                  {t('moveHere', entryTitle(entry))}
                </Button>
              ))}
            </section>
          )}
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
            {offerCurrent && (
              <Button
                type="button"
                variant="outline"
                className={cn(buttonClass, outlineButtonClass, 'justify-self-start')}
                onClick={() => {
                  setUrl(offerCurrent)
                  setError(null)
                }}
              >
                {t('useCurrentUrl')}
              </Button>
            )}
          </Field>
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
          <Field label={t('fieldMatchMode')}>
            <ChoiceCards
              value={kind}
              onChange={setKind}
              options={[
                {value: 'site', label: t('matchSite')},
                {value: 'exact', label: t('matchExact'), hint: t('matchExactHint')},
                {value: 'rule', label: t('matchRule'), hint: t('matchRuleHint')}
              ]}
            />
            <HelpLink topic="matchMode" label="faqMatchLink" />
          </Field>
        </fieldset>
        {confirmingDelete && editing && lastProtector && (
          <section role="alert" className="bg-accent text-accent-foreground mx-4 mb-3 grid grid-cols-1 gap-2 rounded-[10px] p-3">
            <p className="text-xs leading-relaxed">{t('deleteLastWarning')}</p>
            {!editing.rule && editing.matchMode === 'site' && (
              <Button
                type="button"
                variant="outline"
                className={cn(buttonClass, outlineButtonClass, 'justify-self-start')}
                disabled={busy}
                onClick={() => void keepAsRule()}
              >
                {t('keepAsRule')}
              </Button>
            )}
          </section>
        )}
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
              {t(pending.entry.matchMode === 'site' ? 'saveNoticeSite' : 'saveNoticeExact')}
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
            {pending.prefs.cover && protectsNew(entries, pending.entry, editing) && (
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
