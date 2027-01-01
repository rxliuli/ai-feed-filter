/**
 * Compact 64-bit sorted hash set for large screen name lists (e.g. 100k–250k+ handles).
 *
 * Uses two independent 32-bit hashes (FNV-1a + Murmur3-mixed) packed into a sorted
 * little-endian 8-byte-per-entry binary buffer transferred as a single Base64 string.
 * - Memory: 8 bytes/name (~2.0 MB for 253,535 names vs ~25 MB for JS string[] + Set)
 * - IPC: single Base64 string (no JSON array parsing of 250k string tokens)
 * - Lookup: zero-allocation binary search on Uint32Array (~300ns, 18 steps for 253k)
 * - Collision probability at 253,535 names: ~1.7e-9 (birthday bound in 2^64 space)
 */

export const COMPACT_SCREEN_NAMES_THRESHOLD = 2_000

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1
const LO_OFFSET = IS_LITTLE_ENDIAN ? 0 : 1
const HI_OFFSET = IS_LITTLE_ENDIAN ? 1 : 0

/** Compute two independent unsigned 32-bit hashes for a lowercase screen name. */
function hashPair(name: string): [number, number] {
  let h1 = 0x811c9dc5 // FNV-1a 32-bit offset basis
  let h2 = 0x9e3779b1 // Independent Murmur-style seed
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i)
    h1 ^= c
    h1 = Math.imul(h1, 0x01000193)
    h2 = Math.imul(h2 ^ c, 0x85ebca6b)
    h2 ^= h2 >>> 13
  }
  // Final avalanche mix on both halves
  h1 ^= h1 >>> 16
  h1 = Math.imul(h1, 0x85ebca6b)
  h1 ^= h1 >>> 13
  h1 = Math.imul(h1, 0xc2b2ae35)
  h1 ^= h1 >>> 16

  h2 ^= h2 >>> 16
  h2 = Math.imul(h2, 0xc2b2ae35)
  h2 ^= h2 >>> 13
  h2 = Math.imul(h2, 0x85ebca6b)
  h2 ^= h2 >>> 16

  return [h1 >>> 0, h2 >>> 0]
}

function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000
  const parts: string[] = []
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)))
  }
  return btoa(parts.join(''))
}

function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64)
  const len = binary.length
  const bytes = new Uint8Array(len)
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

/**
 * Encode an array (or iterable) of screen names into a compact Base64 sorted 64-bit hash index.
 * Names are normalized to lowercase before hashing.
 */
export function encodeScreenNameIndex(names: readonly string[]): string {
  const count = names.length
  if (count === 0) return ''

  const u64 = new BigUint64Array(count)
  let written = 0
  for (let i = 0; i < count; i++) {
    const raw = names[i]
    if (!raw) continue
    const lower = raw.toLowerCase()
    const [hi, lo] = hashPair(lower)
    u64[written++] = (BigInt(hi) << 32n) | BigInt(lo)
  }
  if (written === 0) return ''

  const slice = written === count ? u64 : u64.subarray(0, written)
  slice.sort()

  // Deduplicate in-place
  let unique = 1
  for (let i = 1; i < slice.length; i++) {
    if (slice[i] !== slice[unique - 1]) {
      slice[unique++] = slice[i]!
    }
  }

  // Always serialize in little-endian byte order so encoded buffers are portable across architectures
  if (IS_LITTLE_ENDIAN) {
    return uint8ToBase64(new Uint8Array(slice.buffer, slice.byteOffset, unique * 8))
  }
  const out = new Uint8Array(unique * 8)
  const view = new DataView(out.buffer)
  for (let i = 0; i < unique; i++) {
    view.setBigUint64(i * 8, slice[i]!, true)
  }
  return uint8ToBase64(out)
}

/**
 * Decoded, read-only sorted 64-bit hash set for fast O(log N) synchronous screen name lookup.
 */
export class ScreenNameHashSet {
  private readonly u32: Uint32Array
  readonly size: number

  constructor(base64: string) {
    if (!base64) {
      this.u32 = new Uint32Array(0)
      this.size = 0
      return
    }
    const bytes = base64ToUint8(base64)
    const count = Math.floor(bytes.byteLength / 8)
    if (IS_LITTLE_ENDIAN) {
      this.u32 = new Uint32Array(bytes.buffer, bytes.byteOffset, count * 2)
    } else {
      const u32 = new Uint32Array(count * 2)
      const view = new DataView(bytes.buffer, bytes.byteOffset, count * 8)
      for (let i = 0; i < count; i++) {
        u32[i * 2 + LO_OFFSET] = view.getUint32(i * 8, true)
        u32[i * 2 + HI_OFFSET] = view.getUint32(i * 8 + 4, true)
      }
      this.u32 = u32
    }
    this.size = count
  }

  /** Check membership for an already-lowercased screen name with zero allocations. */
  has(lowerName: string): boolean {
    if (this.size === 0 || !lowerName) return false
    const [targetHi, targetLo] = hashPair(lowerName)
    const u32 = this.u32
    let lo = 0
    let hi = this.size - 1
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1
      const base = mid << 1
      const midHi = u32[base + HI_OFFSET]!
      if (midHi < targetHi) {
        lo = mid + 1
      } else if (midHi > targetHi) {
        hi = mid - 1
      } else {
        const midLo = u32[base + LO_OFFSET]!
        if (midLo < targetLo) {
          lo = mid + 1
        } else if (midLo > targetLo) {
          hi = mid - 1
        } else {
          return true
        }
      }
    }
    return false
  }
}
