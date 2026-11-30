import {describe, expect, it} from 'vitest'
import {
  base64ToBytes,
  bytesToBase64,
  generateTrayKey,
  isTrayKey,
  makeStamp,
  openTrayItem,
  openTrayItems,
  PAD_BLOCK,
  parseStamp,
  parseTray,
  sealTrayRecord,
  trayItemId,
  trayPublicKey,
  type TrayItem
} from '../src/index.ts'

const RECORD = {url: 'https://example.com/novel/12?p=3', title: '第十二章', at: 1_700_000_000_000}

/** Flips one bit of a base64 field. */
function flip(base64: string, at = 0): string {
  const bytes = base64ToBytes(base64)
  bytes[at] = bytes[at]! ^ 1
  return bytesToBase64(bytes)
}

describe('tray', () => {
  it('a record sealed with the public key opens with the private key', async () => {
    const key = await generateTrayKey()
    expect(isTrayKey(key)).toBe(true)
    const item = await sealTrayRecord(trayPublicKey(key), RECORD)
    expect(JSON.stringify(item)).not.toMatch(/example|novel|十二/)
    expect(await openTrayItem(key, item)).toEqual(RECORD)
    expect(trayItemId(item)).toBe(item.iv)
  })

  it('openTrayItems opens a batch in order, with null for what does not open', async () => {
    const key = await generateTrayKey()
    const other = await generateTrayKey()
    const second = {...RECORD, url: 'https://example.com/2', at: RECORD.at + 1}
    const items = [
      await sealTrayRecord(trayPublicKey(key), RECORD),
      await sealTrayRecord(trayPublicKey(other), RECORD),
      await sealTrayRecord(trayPublicKey(key), second)
    ]
    expect(await openTrayItems(key, items)).toEqual([RECORD, null, second])
    expect(await openTrayItems(key, [])).toEqual([])
    expect(await openTrayItems({...key, d: 'AAAA'}, items)).toEqual([null, null, null])
  })

  it('every record has its own ephemeral key and IV', async () => {
    const key = await generateTrayKey()
    const a = await sealTrayRecord(trayPublicKey(key), RECORD)
    const b = await sealTrayRecord(trayPublicKey(key), RECORD)
    expect(a.e).not.toBe(b.e)
    expect(a.iv).not.toBe(b.iv)
    expect(a.ct).not.toBe(b.ct)
  })

  it('another key, or any tampering, opens nothing', async () => {
    const key = await generateTrayKey()
    const other = await generateTrayKey()
    const item = await sealTrayRecord(trayPublicKey(key), RECORD)
    expect(await openTrayItem(other, item)).toBeNull()
    const tampered: TrayItem[] = [
      {...item, ct: flip(item.ct, 3)},
      {...item, iv: flip(item.iv)},
      {...item, e: flip(item.e, 10)},
      {...item, e: 'not base64!'},
      {...item, ct: ''}
    ]
    for (const bad of tampered) expect(await openTrayItem(key, bad)).toBeNull()
  })

  it('pads plaintexts, so lengths only show a block count', async () => {
    const key = await generateTrayKey()
    const pub = trayPublicKey(key)
    const short = await sealTrayRecord(pub, {...RECORD, url: 'https://a.test/', title: ''})
    const longer = await sealTrayRecord(pub, {...RECORD, url: `https://a.test/${'x'.repeat(100)}`, title: 'A title'})
    const sizeOf = (item: TrayItem) => base64ToBytes(item.ct).length
    expect(sizeOf(short)).toBe(sizeOf(longer))
    expect((sizeOf(short) - 16) % PAD_BLOCK).toBe(0)
    const huge = await sealTrayRecord(pub, {...RECORD, url: `https://a.test/${'x'.repeat(PAD_BLOCK)}`})
    expect(sizeOf(huge)).toBe(sizeOf(short) + PAD_BLOCK)
    expect((await openTrayItem(key, huge))?.url).toHaveLength(15 + PAD_BLOCK)
  })

  it('stamp and tray parsing drop what is malformed', async () => {
    const key = await generateTrayKey()
    const stamp = makeStamp(key)
    expect(parseStamp(JSON.parse(JSON.stringify(stamp)))).toBe(trayPublicKey(key))
    for (const bad of [undefined, null, {}, {v: 2, k: stamp.k}, {v: 1, k: 'AAAA'}, {v: 1, k: '%%'}]) {
      expect(parseStamp(bad)).toBeNull()
    }
    const item = await sealTrayRecord(stamp.k, RECORD)
    expect(parseTray([item, {e: 1}, null, 'x', {...item, extra: 1}])).toEqual([item, item])
    expect(parseTray(undefined)).toEqual([])
    expect(parseTray({})).toEqual([])
  })

  it('isTrayKey checks every field is a 32-byte base64url value', async () => {
    const key = await generateTrayKey()
    expect(isTrayKey({...key, extra: 1})).toBe(true)
    for (const bad of [null, {}, {...key, d: undefined}, {...key, x: 'AA'}, {...key, y: '!!'}]) {
      expect(isTrayKey(bad)).toBe(false)
    }
  })
})
