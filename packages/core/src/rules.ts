import {CoreError} from './errors.ts'
import {hostCandidates, hostOf, normalizeExactUrl, normalizeHost, parseUserUrl} from './url.ts'

/**
 * Rules say what is protected: history cleaning, the match table and the
 * cover all follow them. Bookmarks and history items are only linked to
 * rules by URL: a bookmark is protected while an active rule covers it.
 */

/** `site`: the whole site including every subdomain. `exact`: this one address only. */
export type MatchMode = 'site' | 'exact'

interface RuleBase {
  createdAt: number
  /**
   * Set while the user has paused this rule: it protects nothing (no cover,
   * no history cleaning) until resumed, which cleans again like a new rule.
   * Absent means active.
   */
  paused?: true
}

export interface SiteRule extends RuleBase {
  mode: 'site'
  /** Normalized host (see `normalizeHost`); every subdomain is covered too. */
  host: string
}

export interface ExactRule extends RuleBase {
  mode: 'exact'
  /** The address as entered (http(s)); matched by `normalizeExactUrl`. */
  url: string
}

export type Rule = SiteRule | ExactRule

/**
 * A rule's identity: `site:<host>` or `exact:<normalized url>`. Rules have
 * no id; two rules with the same key are the same rule (`normalizeRules`
 * merges them).
 */
export function ruleKey(rule: Rule): string {
  return rule.mode === 'site' ? `site:${rule.host}` : `exact:${normalizeExactUrl(rule.url) ?? rule.url}`
}

/** The host a rule is about: its own for `site`, the URL's for `exact`. */
export function ruleHost(rule: Rule): string | null {
  return rule.mode === 'site' ? rule.host : hostOf(rule.url)
}

/**
 * A new rule from user input: a host or a URL (whose host a `site` rule
 * takes). A leading `*.` is dropped, since subdomains are always covered.
 * Throws `invalid-url`.
 */
export function createRule(input: string, mode: MatchMode, now: number): Rule {
  const parsed = parseUserUrl(input.trim().replace(/^\*\./, ''))
  if (!parsed) throw new CoreError('invalid-url')
  if (mode === 'exact') return {mode, url: parsed.href, createdAt: now}
  const host = normalizeHost(parsed.hostname)
  if (!host) throw new CoreError('invalid-url')
  return {mode, host, createdAt: now}
}

/** Is `url` covered by this rule (paused or not)? Same rules as the hashed match table. */
export function ruleCoversUrl(rule: Rule, url: string): boolean {
  const host = hostOf(url)
  if (!host) return false
  if (rule.mode === 'site') return hostCandidates(host).includes(rule.host)
  const target = normalizeExactUrl(rule.url)
  return target !== null && normalizeExactUrl(url) === target
}

/** Does `a` cover every URL `b` does? */
export function ruleContains(a: Rule, b: Rule): boolean {
  if (a.mode === 'exact') return b.mode === 'exact' && ruleKey(a) === ruleKey(b)
  const host = ruleHost(b)
  return host !== null && hostCandidates(host).includes(a.host)
}

/** The rules (paused or not) that cover `url`. */
export function rulesCovering(rules: readonly Rule[], url: string): Rule[] {
  return rules.filter((r) => ruleCoversUrl(r, url))
}

/** `active`: an active rule covers `url`; `paused`: only paused ones do; `none`: no rule does. */
export type Coverage = 'active' | 'paused' | 'none'

export function coverageOf(rules: readonly Rule[], url: string): Coverage {
  const covering = rulesCovering(rules, url)
  if (covering.length === 0) return 'none'
  return covering.some((r) => !r.paused) ? 'active' : 'paused'
}

export function activeRules(rules: readonly Rule[]): Rule[] {
  return rules.filter((r) => !r.paused)
}

function withPaused<T extends Rule>(rule: T, paused: boolean): T {
  const next = {...rule}
  if (paused) next.paused = true
  else delete next.paused
  return next
}

/**
 * Merges rules with the same key (paused only if every copy is; the earliest
 * `createdAt`), then drops every rule another one makes redundant: one whose
 * whole scope a different rule covers, when that rule is active or this one
 * is paused too. What is protected right now never changes, but the list has
 * no "whole site" plus "one of its pages" pairs. Order is kept.
 */
export function normalizeRules(rules: readonly Rule[]): Rule[] {
  const byKey = new Map<string, Rule>()
  for (const rule of rules) {
    const key = ruleKey(rule)
    const seen = byKey.get(key)
    if (!seen) {
      byKey.set(key, withPaused(rule, rule.paused === true))
      continue
    }
    byKey.set(key, withPaused({...seen, createdAt: Math.min(seen.createdAt, rule.createdAt)}, seen.paused === true && rule.paused === true))
  }
  const merged = [...byKey.values()]
  return merged.filter(
    (b) => !merged.some((a) => a !== b && ruleContains(a, b) && (!a.paused || b.paused === true))
  )
}

/** A rule `candidate` would duplicate: the same key, or an active rule that already covers all of it. */
export function findRuleConflict(rules: readonly Rule[], candidate: Rule): {rule: Rule; same: boolean} | undefined {
  const key = ruleKey(candidate)
  const same = rules.find((r) => ruleKey(r) === key)
  if (same) return {rule: same, same: true}
  const covering = rules.find((r) => !r.paused && ruleContains(r, candidate))
  return covering ? {rule: covering, same: false} : undefined
}

/**
 * The active rules in `after` that protect something no active rule in
 * `before` did: what a change newly protects (to clean, and to ask for the
 * address-bar check). Checked one rule at a time, like containment.
 */
export function newlyProtectedRules(before: readonly Rule[], after: readonly Rule[]): Rule[] {
  const old = activeRules(before)
  return activeRules(after).filter((rule) => !old.some((r) => ruleContains(r, rule)))
}

/** Pauses (or resumes) the rules with these keys. */
export function setRulesPaused(rules: readonly Rule[], keys: ReadonlySet<string>, paused: boolean): Rule[] {
  return normalizeRules(rules.map((r) => (keys.has(ruleKey(r)) ? withPaused(r, paused) : r)))
}

/**
 * Pausing from a bookmark: every active rule covering `url` is paused, so
 * the address really shows normally; resuming resumes every paused one.
 */
export function setRulesPausedFor(rules: readonly Rule[], url: string, paused: boolean): Rule[] {
  const keys = new Set(rulesCovering(rules, url).filter((r) => (r.paused === true) !== paused).map(ruleKey))
  return setRulesPaused(rules, keys, paused)
}

/** What a rule shows in the list: its host, or its URL. */
export function ruleLabel(rule: Rule): string {
  return rule.mode === 'site' ? rule.host : rule.url
}

/** Case-insensitive search over the host / URL; every whitespace-separated term must match. */
export function searchRules(rules: readonly Rule[], query: string): Rule[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return [...rules]
  return rules.filter((r) => terms.every((term) => ruleLabel(r).toLowerCase().includes(term)))
}

/** The hosts and exact URLs to clean for these rules (what the background `purge` takes). */
export function purgeTargets(rules: readonly Rule[]): {hosts: string[]; urls: string[]} {
  const hosts: string[] = []
  const urls: string[] = []
  for (const rule of rules) {
    if (rule.mode === 'site') hosts.push(rule.host)
    else urls.push(rule.url)
  }
  return {hosts, urls}
}
