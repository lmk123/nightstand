import {useState} from 'react'
import {Pause, Play, Plus, Trash2} from 'lucide-react'
import {cn} from 'cn'
import {removeRuleImpact, ruleCoversUrl, ruleKey, ruleLabel, type Rule, type VaultData} from '@nightstand/core'
import {Button} from '@/components/ui/button'
import {t} from '@/platform/i18n'
import {SiteAvatar} from '../components/Avatar'
import {Header} from '../components/Header'
import {buttonClass, viewClass} from '../components/styles'
import {HelpLink} from '../help'

/**
 * Settings → Protected sites: the rules. Unlike the bookmark list, this view
 * shows domains and URLs — it is two clicks deep, and managing rules needs
 * them. Deleting a rule also deletes the bookmarks and history only it
 * protected (the confirmation says how many).
 */
export function Sites({
  data,
  notice,
  onBack,
  onAdd,
  onTogglePause,
  onDelete
}: {
  data: VaultData
  notice?: React.ReactNode
  onBack: () => void
  onAdd: () => void
  onTogglePause: (rule: Rule) => void
  onDelete: (rule: Rule) => Promise<void>
}) {
  const [confirming, setConfirming] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  return (
    <div className={viewClass}>
      <Header title={t('sitesTitle')} onBack={onBack} />
      {notice && <div className="pt-2">{notice}</div>}
      <ul className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2">
        {data.rules.length === 0 && <li className="text-muted-foreground px-6 py-8 text-center text-[13px] leading-relaxed">{t('sitesEmpty')}</li>}
        {data.rules.map((rule) => {
          const key = ruleKey(rule)
          const label = ruleLabel(rule)
          const icon = data.bookmarks.find((b) => b.icon && ruleCoversUrl(rule, b.url))?.icon
          const impact = confirming === key ? removeRuleImpact(data, key) : null
          return (
            <li key={key} className="group grid shrink-0 grid-cols-1 rounded-[10px] hover:bg-muted">
              <div className="flex min-h-12 items-center gap-2.5 py-1.5 pr-1.5 pl-2">
                <span className={cn('flex min-w-0 flex-1 items-center gap-2.5', rule.paused && '*:opacity-50')}>
                  <SiteAvatar text={label} icon={icon} />
                  <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]" title={label}>
                    {label}
                  </span>
                </span>
                {rule.mode === 'exact' && (
                  <span className="bg-track text-subtle-foreground shrink-0 rounded-full px-2 py-px text-[11px]">{t('matchExact')}</span>
                )}
                {rule.paused && (
                  <span className="bg-track text-subtle-foreground shrink-0 rounded-full px-2 py-px text-[11px]">{t('entryPaused')}</span>
                )}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="rounded-lg"
                  onClick={() => onTogglePause(rule)}
                  aria-label={t(rule.paused ? 'resumeEntry' : 'pauseEntry')}
                  title={t(rule.paused ? 'resumeEntry' : 'pauseEntry')}
                >
                  {rule.paused ? <Play /> : <Pause />}
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-destructive hover:text-destructive rounded-lg"
                  onClick={() => {
                    setFailed(false)
                    setConfirming(confirming === key ? null : key)
                  }}
                  aria-label={t('delete')}
                  title={t('delete')}
                  aria-expanded={confirming === key}
                >
                  <Trash2 />
                </Button>
              </div>
              {impact && (
                <div role="alert" className="bg-destructive-soft border-destructive-line mx-2 mb-2 grid grid-cols-1 gap-2 rounded-xl border p-3">
                  <p className="text-[12.5px] leading-relaxed break-all">
                    {t('siteDeleteText', label, String(impact.bookmarks.length), String(impact.history.length))}
                  </p>
                  {failed && <p className="text-destructive text-xs">{t('errSaveFailed')}</p>}
                  <div className="flex gap-2">
                    <Button
                      variant="destructive"
                      className="h-9 rounded-lg px-3.5 text-[13px]"
                      onClick={() =>
                        onDelete(rule).then(
                          () => setConfirming(null),
                          (e: unknown) => {
                            console.error(e)
                            setFailed(true)
                          }
                        )
                      }
                    >
                      <Trash2 />
                      {t('confirmDelete')}
                    </Button>
                    <Button variant="ghost" className="text-subtle-foreground h-9 rounded-lg px-3 text-[13px]" onClick={() => setConfirming(null)}>
                      {t('cancel')}
                    </Button>
                  </div>
                </div>
              )}
            </li>
          )
        })}
      </ul>
      <footer className="border-line grid grid-cols-1 gap-2 border-t p-3 pt-2.5">
        <Button className={buttonClass} onClick={onAdd}>
          <Plus />
          {t('sitesAdd')}
        </Button>
        <HelpLink topic="sites" label="faqSitesLink" />
      </footer>
    </div>
  )
}
