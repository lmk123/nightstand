import {useState} from 'react'
import {Pause, Play, Plus, Trash2} from 'lucide-react'
import {cn} from 'cn'
import {removeKeywordImpact, type KeywordRule, type VaultData} from '@nightstand/core'
import {Button} from '@/components/ui/button'
import {t} from '@/platform/i18n'
import {Header} from '../components/Header'
import {buttonClass, viewClass} from '../components/styles'
import {HelpLink} from '../help'

/**
 * Settings → Title keywords: pages whose title contains one are protected
 * like a protected site's pages, whatever their address. Deleting one also
 * deletes the history only it protected (the confirmation says how many).
 */
export function Keywords({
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
  onTogglePause: (rule: KeywordRule) => void
  onDelete: (rule: KeywordRule) => Promise<void>
}) {
  const [confirming, setConfirming] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  return (
    <div className={viewClass}>
      <Header title={t('keywordsTitle')} onBack={onBack} />
      {notice && <div className="pt-2">{notice}</div>}
      <ul className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2">
        {data.keywords.length === 0 && (
          <li className="text-muted-foreground px-6 py-8 text-center text-[13px] leading-relaxed">{t('keywordsEmpty')}</li>
        )}
        {data.keywords.map((rule) => {
          const impact = confirming === rule.keyword ? removeKeywordImpact(data, rule.keyword) : null
          return (
            <li key={rule.keyword} className="group grid shrink-0 grid-cols-1 rounded-[10px] hover:bg-muted">
              <div className="flex min-h-12 items-center gap-2.5 py-1.5 pr-1.5 pl-3">
                <span className={cn('min-w-0 flex-1 truncate text-[13px]', rule.paused && 'opacity-50')} title={rule.keyword}>
                  {rule.keyword}
                </span>
                {rule.paused && (
                  <span className="bg-track text-subtle-foreground shrink-0 rounded-full px-2 py-px text-[11px]">{t('entryPaused')}</span>
                )}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="rounded-lg"
                  onClick={() => onTogglePause(rule)}
                  aria-label={t(rule.paused ? 'resumeKeyword' : 'pauseKeyword')}
                  title={t(rule.paused ? 'resumeKeyword' : 'pauseKeyword')}
                >
                  {rule.paused ? <Play /> : <Pause />}
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-destructive hover:text-destructive rounded-lg"
                  onClick={() => {
                    setFailed(false)
                    setConfirming(confirming === rule.keyword ? null : rule.keyword)
                  }}
                  aria-label={t('delete')}
                  title={t('delete')}
                  aria-expanded={confirming === rule.keyword}
                >
                  <Trash2 />
                </Button>
              </div>
              {impact && (
                <div role="alert" className="bg-destructive-soft border-destructive-line mx-2 mb-2 grid grid-cols-1 gap-2 rounded-xl border p-3">
                  <p className="text-[12.5px] leading-relaxed break-all">{t('keywordDeleteText', rule.keyword, String(impact.history.length))}</p>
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
          {t('keywordsAdd')}
        </Button>
        <HelpLink topic="keywords" label="faqKeywordsLink" />
      </footer>
    </div>
  )
}
