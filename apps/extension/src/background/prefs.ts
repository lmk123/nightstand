import {loadPrefs} from '@/platform/storage'
import {cached} from './cached'

/** Cached preferences; `cover.ts` drops them when they change (before acting on the change). */
export const prefsCache = cached(loadPrefs)

export const getPrefs = prefsCache.get

/**
 * Is covering on? Then a protected tab's title may be the cover's neutral
 * one rather than the page's, even in a tab the user showed: the page covers
 * itself again (leaving the window, idle) before the background hears of it.
 */
export async function coveringOn(): Promise<boolean> {
  return (await getPrefs()).cover
}
