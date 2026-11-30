import {describe, expect, it} from 'vitest'
import {
  coverageOf,
  createRule,
  findRuleConflict,
  isCoreError,
  newlyProtectedRules,
  normalizeRules,
  purgeTargets,
  ruleContains,
  ruleCoversUrl,
  ruleKey,
  searchRules,
  setRulesPausedFor,
  type Rule
} from '../src/index.ts'

const site = (host: string, paused = false): Rule => ({mode: 'site', host, createdAt: 1, ...(paused ? {paused: true as const} : {})})
const exact = (url: string, paused = false): Rule => ({mode: 'exact', url, createdAt: 1, ...(paused ? {paused: true as const} : {})})

describe('createRule', () => {
  it('takes a host or a URL; site rules keep only the normalized host', () => {
    expect(createRule(' https://WWW.Example.com/a?b ', 'site', 5)).toEqual({mode: 'site', host: 'example.com', createdAt: 5})
    expect(createRule('*.cdn.test', 'site', 5)).toEqual({mode: 'site', host: 'cdn.test', createdAt: 5})
    expect(createRule('example.com/a', 'exact', 5)).toEqual({mode: 'exact', url: 'https://example.com/a', createdAt: 5})
  })
  it('throws invalid-url', () => {
    for (const bad of ['', '   ', 'ftp://example.com', 'javascript:alert(1)']) {
      try {
        createRule(bad, 'site', 1)
        expect.unreachable(bad)
      } catch (error) {
        expect(isCoreError(error, 'invalid-url')).toBe(true)
      }
    }
  })
})

describe('ruleCoversUrl', () => {
  it('site rules cover the host and subdomains on label boundaries', () => {
    const rule = site('example.com')
    expect(ruleCoversUrl(rule, 'https://example.com/')).toBe(true)
    expect(ruleCoversUrl(rule, 'http://www.example.com/x')).toBe(true)
    expect(ruleCoversUrl(rule, 'https://a.b.example.com/')).toBe(true)
    expect(ruleCoversUrl(rule, 'https://evil-example.com/')).toBe(false)
    expect(ruleCoversUrl(rule, 'https://example.com.evil.test/')).toBe(false)
    expect(ruleCoversUrl(rule, 'chrome://history')).toBe(false)
  })
  it('exact rules cover only the same normalized address', () => {
    const rule = exact('https://example.com/a?b=1')
    expect(ruleCoversUrl(rule, 'http://www.example.com/a/?b=1#top')).toBe(true)
    expect(ruleCoversUrl(rule, 'https://example.com/a?b=2')).toBe(false)
    expect(ruleCoversUrl(rule, 'https://example.com/')).toBe(false)
  })
})

describe('ruleContains', () => {
  it('a site contains its subdomains and their pages; an exact rule only itself', () => {
    expect(ruleContains(site('example.com'), site('blog.example.com'))).toBe(true)
    expect(ruleContains(site('example.com'), exact('https://blog.example.com/x'))).toBe(true)
    expect(ruleContains(site('blog.example.com'), site('example.com'))).toBe(false)
    expect(ruleContains(exact('https://example.com/'), site('example.com'))).toBe(false)
    expect(ruleContains(exact('https://example.com/x/'), exact('http://example.com/x'))).toBe(true)
  })
})

describe('normalizeRules', () => {
  it('merges the same scope: paused only if every copy is, earliest createdAt', () => {
    const merged = normalizeRules([{...site('example.com', true), createdAt: 9}, {...site('example.com'), createdAt: 3}, site('example.org', true), site('example.org', true)])
    expect(merged).toEqual([{mode: 'site', host: 'example.com', createdAt: 3}, {...site('example.org', true)}])
  })
  it('drops what another rule makes redundant, as long as that changes nothing protected now', () => {
    expect(normalizeRules([exact('https://example.com/x'), site('blog.example.com'), site('example.com')]).map(ruleKey)).toEqual(['site:example.com'])
    // An active rule under a paused one still protects on its own.
    expect(normalizeRules([site('example.com', true), exact('https://example.com/x'), site('blog.example.com', true)]).map(ruleKey)).toEqual([
      'site:example.com',
      'exact:example.com/x',
      'site:blog.example.com'
    ])
    // Paused under paused stays: resuming it must not mean resuming the parent.
    expect(normalizeRules([site('example.com', true), site('blog.example.com', true)]).map(ruleKey)).toEqual([
      'site:example.com',
      'site:blog.example.com'
    ])
    // Paused under an active one is redundant.
    expect(normalizeRules([site('example.com'), exact('https://example.com/x', true)]).map(ruleKey)).toEqual(['site:example.com'])
  })
})

describe('coverage and conflicts', () => {
  const rules = [site('example.com', true), exact('https://example.com/a'), site('example.org')]
  it('coverageOf tells active, paused-only and none apart', () => {
    expect(coverageOf(rules, 'https://example.com/a')).toBe('active')
    expect(coverageOf(rules, 'https://example.com/b')).toBe('paused')
    expect(coverageOf(rules, 'https://x.example.org/')).toBe('active')
    expect(coverageOf(rules, 'https://example.net/')).toBe('none')
  })
  it('findRuleConflict reports the same scope (paused or not) and active rules that already cover it', () => {
    expect(findRuleConflict(rules, createRule('www.example.com', 'site', 9))).toEqual({rule: rules[0], same: true})
    expect(findRuleConflict(rules, exact('https://a.example.org/'))).toEqual({rule: rules[2], same: false})
    // Only a paused rule covers it: adding it protects something.
    expect(findRuleConflict(rules, exact('https://example.com/b'))).toBeUndefined()
  })
  it('newlyProtectedRules lists active rules nothing active covered before', () => {
    const before = [site('example.com', true), site('example.org')]
    const after = [site('example.com'), site('example.org'), exact('https://example.org/x'), site('example.net', true)]
    expect(newlyProtectedRules(before, after).map(ruleKey)).toEqual(['site:example.com'])
  })
  it('setRulesPausedFor pauses every rule covering the address and resumes only the narrowest', () => {
    const start = [site('example.com', true), exact('https://example.com/a'), site('example.org')]
    const paused = setRulesPausedFor(start, 'https://example.com/a', true)
    expect(coverageOf(paused, 'https://example.com/a')).toBe('paused')
    expect(coverageOf(paused, 'https://example.org/')).toBe('active')
    const resumed = setRulesPausedFor(paused, 'https://example.com/a', false)
    // Back where it started: the exact rule again, not the whole site.
    expect(resumed).toEqual(start)
    expect(coverageOf(resumed, 'https://example.com/zzz')).toBe('paused')
    // Resuming from another page of the site resumes the site, which makes the exact rule redundant.
    const site2 = setRulesPausedFor(paused, 'https://example.com/zzz', false)
    expect(site2.map(ruleKey)).toEqual(['site:example.com', 'site:example.org'])
    // Among site rules the deepest host wins.
    const nested = [site('example.com', true), site('blog.example.com', true)]
    expect(setRulesPausedFor(nested, 'https://blog.example.com/p', false)).toEqual([site('example.com', true), site('blog.example.com')])
  })
})

describe('helpers', () => {
  it('searchRules and purgeTargets', () => {
    const rules = [site('example.com'), exact('https://example.org/page')]
    expect(searchRules(rules, 'ORG page')).toEqual([rules[1]])
    expect(searchRules(rules, ' ')).toEqual(rules)
    expect(purgeTargets(rules)).toEqual({hosts: ['example.com'], urls: ['https://example.org/page']})
  })
})
