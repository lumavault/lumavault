import { isMp4 } from '#/lib/media-container.js'
import { describe, expect, it } from 'vitest'

function ftypBytes(
  majorBrand: string,
  compatibleBrands: string[] = [],
  minorVersion = 0,
): Uint8Array {
  const size = 16 + compatibleBrands.length * 4
  const buf = new Uint8Array(size)
  const view = new DataView(buf.buffer)
  view.setUint32(0, size, false)
  buf.set(Buffer.from('ftyp', 'ascii'), 4)
  buf.set(Buffer.from(majorBrand, 'ascii'), 8)
  view.setUint32(12, minorVersion, false)
  compatibleBrands.forEach((brand, index) => {
    buf.set(Buffer.from(brand, 'ascii'), 16 + index * 4)
  })
  return buf
}

function extendedFtypBytes(
  majorBrand: string,
  compatibleBrands: string[] = [],
): Uint8Array {
  const size = 24 + compatibleBrands.length * 4
  const buf = new Uint8Array(size)
  const view = new DataView(buf.buffer)
  view.setUint32(0, 1, false)
  buf.set(Buffer.from('ftyp', 'ascii'), 4)
  view.setBigUint64(8, BigInt(size), false)
  buf.set(Buffer.from(majorBrand, 'ascii'), 16)
  view.setUint32(20, 0, false)
  compatibleBrands.forEach((brand, index) => {
    buf.set(Buffer.from(brand, 'ascii'), 24 + index * 4)
  })
  return buf
}

describe('isMp4', () => {
  it.each([
    ['isom major brand', ftypBytes('isom', ['isom', 'iso2', 'avc1', 'mp41'])],
    ['mp42 major brand', ftypBytes('mp42', ['mp42', 'isom'])],
    ['M4V major brand', ftypBytes('M4V ', ['M4V ', 'mp42'])],
    [
      'vendor major with mp42 compatible brand',
      ftypBytes('XAVC', ['XAVC', 'mp42']),
    ],
    ['64-bit extended ftyp box', extendedFtypBytes('isom', ['iso2'])],
  ])('accepts %s', (_label, bytes) => {
    expect(isMp4(bytes)).toBe(true)
  })

  it.each([
    ['QuickTime', ftypBytes('qt  ', ['qt  '])],
    ['QuickTime listing an MP4 brand', ftypBytes('qt  ', ['qt  ', 'isom'])],
    [
      'vendor major with qt compatible brand',
      ftypBytes('VND1', ['VND1', 'qt  ']),
    ],
    ['HEIC', ftypBytes('heic', ['mif1', 'heic'])],
    ['AVIF', ftypBytes('avif', ['mif1', 'avif'])],
    ['M4A audio listing an MP4 brand', ftypBytes('M4A ', ['M4A ', 'isom'])],
    ['3GPP listing an MP4 brand', ftypBytes('3gp4', ['3gp4', 'isom'])],
    ['3GPP2', ftypBytes('3g2a', ['3g2a'])],
    ['unknown brands', ftypBytes('XXXX', ['YYYY'])],
    [
      'Matroska',
      Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, ...new Uint8Array(16)]),
    ],
    ['an empty file', new Uint8Array(0)],
    ['a file shorter than an ftyp box', Uint8Array.from([0xde, 0xad])],
  ])('refuses %s', (_label, bytes) => {
    expect(isMp4(bytes)).toBe(false)
  })

  it('refuses malformed ftyp boxes', () => {
    // A box size smaller than the 16-byte header.
    const smallBox = ftypBytes('isom')
    new DataView(smallBox.buffer).setUint32(0, 8, false)
    expect(isMp4(smallBox)).toBe(false)

    // An extended box cut off before its 24-byte header ends.
    const truncatedExtended = new Uint8Array(20)
    new DataView(truncatedExtended.buffer).setUint32(0, 1, false)
    truncatedExtended.set(Buffer.from('ftyp', 'ascii'), 4)
    expect(isMp4(truncatedExtended)).toBe(false)
  })
})
