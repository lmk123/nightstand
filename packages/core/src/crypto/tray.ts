/**
 * The tray: how visits to protected pages reach the vault's history while it
 * is locked, without the vault key ever leaving the popup.
 *
 * The vault holds an ECDH P-256 key pair. The private key lives in the
 * encrypted payload (`VaultData.trayKey`); the public key is stored in the
 * clear (`stamp`). The background, which only has the public key, seals each
 * visit as an ECIES-style record — a fresh ephemeral key pair, ECDH, HKDF-SHA256
 * and AES-256-GCM — and appends it to the tray (`tray`). It can add records
 * but never read them. The popup opens them on unlock, merges them into the
 * history and has the background drop them.
 *
 * What someone reading extension storage learns: that the tray exists, how
 * many records it holds (protected page loads since the last unlock) and,
 * per record, a size padded to `PAD_BLOCK` bytes. Not the addresses, titles
 * or times.
 */
import {isFiniteNumber, isRecord, isString} from '../guards.ts'
import {
  base64ToBytes,
  base64UrlToBytes,
  bytesToBase64,
  concatBytes,
  randomBytes,
  utf8Decode,
  utf8Encode,
  type Bytes
} from './encoding.ts'

/** The private key as its JWK fields (base64url): `x`, `y` (public point) and `d`. */
export interface TrayKey {
  x: string
  y: string
  d: string
}

/** One sealed record: the ephemeral public key (raw, base64), the AES-GCM IV and ciphertext. */
export interface TrayItem {
  e: string
  iv: string
  ct: string
}

export interface TrayRecord {
  url: string
  title: string
  /** Epoch ms of the visit. */
  at: number
}

/** The public key as stored in the clear. */
export interface Stamp {
  v: 1
  /** Raw uncompressed P-256 point (65 bytes), base64. */
  k: string
}

const CURVE = {name: 'ECDH', namedCurve: 'P-256'} as const
const LABEL = utf8Encode('nightstand/v1/tray')
/** Plaintexts are padded with spaces to a multiple of this many bytes. */
export const PAD_BLOCK = 256

export async function generateTrayKey(): Promise<TrayKey> {
  const pair = await crypto.subtle.generateKey(CURVE, true, ['deriveBits'])
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey)
  if (!jwk.x || !jwk.y || !jwk.d) throw new Error('P-256 key export lacks its fields')
  return {x: jwk.x, y: jwk.y, d: jwk.d}
}

function rawPublic(key: Pick<TrayKey, 'x' | 'y'>): Bytes {
  return concatBytes(new Uint8Array([4]), base64UrlToBytes(key.x), base64UrlToBytes(key.y))
}

/** The public half of `key`, as `stamp.k` holds it. */
export function trayPublicKey(key: TrayKey): string {
  return bytesToBase64(rawPublic(key))
}

export function makeStamp(key: TrayKey): Stamp {
  return {v: 1, k: trayPublicKey(key)}
}

/** The public key a stored `stamp` holds, or null when it is missing or malformed. */
export function parseStamp(raw: unknown): string | null {
  if (!isRecord(raw) || raw.v !== 1 || !isString(raw.k)) return null
  try {
    return base64ToBytes(raw.k).length === 65 ? raw.k : null
  } catch {
    return null
  }
}

export function isTrayKey(value: unknown): value is TrayKey {
  if (!isRecord(value) || !isString(value.x) || !isString(value.y) || !isString(value.d)) return false
  try {
    return (
      base64UrlToBytes(value.x).length === 32 &&
      base64UrlToBytes(value.y).length === 32 &&
      base64UrlToBytes(value.d).length === 32
    )
  } catch {
    return false
  }
}

async function recordKey(shared: ArrayBuffer, ephemeral: Bytes, recipient: Bytes, usage: KeyUsage): Promise<CryptoKey> {
  const ikm = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    {name: 'HKDF', hash: 'SHA-256', salt: concatBytes(ephemeral, recipient), info: LABEL},
    ikm,
    {name: 'AES-GCM', length: 256},
    false,
    [usage]
  )
}

function pad(bytes: Bytes): Bytes {
  const length = Math.ceil((bytes.length + 1) / PAD_BLOCK) * PAD_BLOCK
  const out = new Uint8Array(length).fill(0x20)
  out.set(bytes)
  return out
}

/** Seals a visit for the vault whose public key is `publicKey` (base64, as in `stamp`). */
export async function sealTrayRecord(publicKey: string, record: TrayRecord): Promise<TrayItem> {
  const recipient = base64ToBytes(publicKey)
  const recipientKey = await crypto.subtle.importKey('raw', recipient, CURVE, false, [])
  const ephemeral = await crypto.subtle.generateKey(CURVE, true, ['deriveBits'])
  const ephemeralRaw = new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey))
  const shared = await crypto.subtle.deriveBits({name: 'ECDH', public: recipientKey}, ephemeral.privateKey, 256)
  const key = await recordKey(shared, ephemeralRaw, recipient, 'encrypt')
  const iv = randomBytes(12)
  const plaintext = pad(utf8Encode(JSON.stringify({u: record.url, t: record.title, at: record.at})))
  const ct = await crypto.subtle.encrypt({name: 'AES-GCM', iv, additionalData: LABEL}, key, plaintext)
  return {e: bytesToBase64(ephemeralRaw), iv: bytesToBase64(iv), ct: bytesToBase64(new Uint8Array(ct))}
}

async function openWith(privateKey: CryptoKey, recipient: Bytes, item: TrayItem): Promise<TrayRecord | null> {
  try {
    const ephemeral = base64ToBytes(item.e)
    const ephemeralKey = await crypto.subtle.importKey('raw', ephemeral, CURVE, false, [])
    const shared = await crypto.subtle.deriveBits({name: 'ECDH', public: ephemeralKey}, privateKey, 256)
    const aes = await recordKey(shared, ephemeral, recipient, 'decrypt')
    const plaintext = await crypto.subtle.decrypt(
      {name: 'AES-GCM', iv: base64ToBytes(item.iv), additionalData: LABEL},
      aes,
      base64ToBytes(item.ct)
    )
    const parsed: unknown = JSON.parse(utf8Decode(new Uint8Array(plaintext)))
    if (!isRecord(parsed) || !isString(parsed.u) || !isString(parsed.t) || !isFiniteNumber(parsed.at)) return null
    return {url: parsed.u, title: parsed.t, at: parsed.at}
  } catch {
    return null
  }
}

/**
 * Opens records sealed for `key`, importing the key once for all of them
 * (the tray can hold thousands). Each is null when it was sealed for another
 * key, was tampered with, or is malformed. Order is kept.
 */
export async function openTrayItems(key: TrayKey, items: readonly TrayItem[]): Promise<(TrayRecord | null)[]> {
  if (items.length === 0) return []
  let privateKey: CryptoKey
  try {
    privateKey = await crypto.subtle.importKey('jwk', {kty: 'EC', crv: 'P-256', ...key}, CURVE, false, ['deriveBits'])
  } catch {
    return items.map(() => null)
  }
  const recipient = rawPublic(key)
  return Promise.all(items.map((item) => openWith(privateKey, recipient, item)))
}

/** Opens one record sealed for `key` (see `openTrayItems`). */
export async function openTrayItem(key: TrayKey, item: TrayItem): Promise<TrayRecord | null> {
  const [record] = await openTrayItems(key, [item])
  return record ?? null
}

function isTrayItem(value: unknown): value is TrayItem {
  return isRecord(value) && isString(value.e) && isString(value.iv) && isString(value.ct)
}

/** The stored tray's well-formed items (anything else is dropped). */
export function parseTray(raw: unknown): TrayItem[] {
  if (!Array.isArray(raw)) return []
  return raw.filter(isTrayItem).map((item) => ({e: item.e, iv: item.iv, ct: item.ct}))
}

/** Names a record in the popup's request to drop it: its IV, random per record. */
export function trayItemId(item: TrayItem): string {
  return item.iv
}
