import {useState} from 'react'
import {EyeOff, RefreshCw} from 'lucide-react'
import {cn} from 'cn'
import type {MatchMode, Prefs} from '@nightstand/core'
import {Button} from '@/components/ui/button'
import {Checkbox} from '@/components/ui/checkbox'
import {Label} from '@/components/ui/label'
import {t} from '@/platform/i18n'
import {mainButtonClass, outlineButtonClass} from './styles'

/** What a save that protects something new is about to move out of the browser. */
export interface PendingProtection {
  /** `title`: a title keyword, which moves history only (no bookmarks). */
  mode: MatchMode | 'title'
  history: number
  bookmarks: number
  prefs: Prefs
}

/**
 * The sheet shown before a save starts protecting a site, URL or title keyword: protecting
 * it moves its history and bookmarks out of the browser right away, so it has
 * to be confirmed (unless the user ticked "don't show again"). It never names
 * the domain: some are revealing on their own. Place it inside a `relative`
 * container tall enough for it.
 */
export function SaveNotice({
  pending,
  busy,
  onBack,
  onConfirm
}: {
  pending: PendingProtection
  busy: boolean
  onBack: () => void
  /** `skipFromNow`: the user ticked "don't show again". */
  onConfirm: (skipFromNow: boolean) => void
}) {
  const [dontShowAgain, setDontShowAgain] = useState(false)
  return (
    <>
      <div aria-hidden className="bg-scrim absolute inset-0" onClick={() => !busy && onBack()} />
      <section
        role="alertdialog"
        aria-labelledby="save-notice-title"
        className="bg-card absolute inset-x-0 bottom-0 grid max-h-full grid-cols-1 gap-3.5 overflow-y-auto rounded-t-[18px] px-4 pt-2.5 pb-4 shadow-[0_-8px_24px_rgb(0_0_0/0.14)]"
      >
        <span aria-hidden className="bg-input h-1 w-9 justify-self-center rounded-full" />
        <h2 id="save-notice-title" className="text-base font-semibold">
          {t('saveNoticeTitle')}
        </h2>
        <p className="text-subtle-foreground text-[13px] leading-relaxed">
          {t(pending.mode === 'site' ? 'saveNoticeSite' : pending.mode === 'exact' ? 'saveNoticeExact' : 'saveNoticeKeyword')}
        </p>
        <ul className="grid grid-cols-2 gap-2">
          <li className="bg-muted rounded-xl p-3 text-[12.5px] leading-snug">{t('saveNoticeHistory', String(pending.history))}</li>
          {pending.mode !== 'title' && (
            <li className="bg-muted rounded-xl p-3 text-[12.5px] leading-snug">{t('saveNoticeBookmarks', String(pending.bookmarks))}</li>
          )}
        </ul>
        {/* The ongoing clean-up is the feature itself: keep it out of the small print. */}
        <p className="text-foreground flex items-start gap-2 text-[13px] leading-snug font-semibold">
          <RefreshCw className="mt-0.5 size-3.5 shrink-0" strokeWidth={2.5} aria-hidden />
          {t('saveNoticeAutoClean')}
        </p>
        {/* So the first covered page isn't a surprise: only when the cover is on. */}
        {pending.prefs.cover && (
          <p className="text-foreground flex items-start gap-2 text-[13px] leading-snug font-semibold">
            <EyeOff className="mt-0.5 size-3.5 shrink-0" strokeWidth={2.5} aria-hidden />
            {pending.mode === 'title'
              ? t(pending.prefs.mute ? 'saveNoticeKeywordCoverMute' : 'saveNoticeKeywordCover')
              : t(pending.prefs.mute ? 'saveNoticeCoverMute' : 'saveNoticeCover')}
          </p>
        )}
        <p className="text-muted-foreground text-xs leading-relaxed">{t('saveNoticeEffects')}</p>
        <Label className="text-subtle-foreground flex min-h-8 items-center gap-2 text-[13px] font-normal">
          <Checkbox checked={dontShowAgain} onCheckedChange={(v) => setDontShowAgain(v === true)} />
          {t('saveNoticeSkip')}
        </Label>
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="outline" className={cn(mainButtonClass, outlineButtonClass)} disabled={busy} onClick={onBack}>
            {t('saveNoticeBack')}
          </Button>
          <Button type="button" className={mainButtonClass} autoFocus disabled={busy} onClick={() => onConfirm(dontShowAgain)}>
            {t('saveNoticeConfirm')}
          </Button>
        </div>
      </section>
    </>
  )
}
