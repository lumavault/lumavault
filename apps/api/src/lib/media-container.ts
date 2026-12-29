// Tells MP4 files from everything else by the ISO BMFF ftyp box they start with.

const MP4_BRANDS = new Set([
  'isom',
  'iso2',
  'iso3',
  'iso4',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'avc1',
  'mp71',
  'M4V ',
  'M4VH',
  'M4VP',
  'f4v ',
  'dash',
  'msdh',
  'msix',
  'MSNV',
  'NDAS',
  'NDSC',
  'NDSH',
  'NDSM',
  'NDSP',
  'NDSS',
  'NDXC',
  'NDXH',
  'NDXM',
  'NDXP',
  'NDXS',
])

const MP4_COMPATIBLE_BRANDS = new Set([
  'isom',
  'iso2',
  'mp41',
  'mp42',
  'avc1',
  'M4V ',
])

// Major brands that are never a video MP4, even when they list a compatible MP4 brand:
// QuickTime, still images and audio files.
const OTHER_BRANDS = new Set([
  'qt  ',
  'heic',
  'heix',
  'hevc',
  'hevx',
  'heim',
  'heis',
  'hevm',
  'hevs',
  'mif1',
  'msf1',
  'avif',
  'avis',
  'M4A ',
  'M4B ',
  'M4P ',
  'f4a ',
  'f4b ',
  'jp2 ',
  'jpx ',
  'jpm ',
  'jxl ',
])

function asciiSlice(bytes: Uint8Array, start: number, end: number): string {
  let out = ''
  for (let i = start; i < end; i++) {
    out += String.fromCharCode(bytes[i]!)
  }
  return out
}

function parseFtypBounds(
  head: Uint8Array,
): { brandOffset: number; brandsStart: number; brandsEnd: number } | null {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength)
  const boxSize = view.getUint32(0, false)
  if (boxSize === 1) {
    if (head.length < 24) {
      return null
    }
    const extSize = view.getBigUint64(8, false)
    if (extSize < 24n) {
      return null
    }
    return {
      brandOffset: 16,
      brandsStart: 24,
      brandsEnd: extSize < BigInt(head.length) ? Number(extSize) : head.length,
    }
  }
  if (boxSize < 16) {
    return null
  }
  return {
    brandOffset: 8,
    brandsStart: 16,
    brandsEnd: Math.min(boxSize, head.length),
  }
}

/** Whether a file's leading bytes are an MP4's. QuickTime MOV and 3GPP files are not. */
export function isMp4(head: Uint8Array): boolean {
  if (head.length < 16 || asciiSlice(head, 4, 8) !== 'ftyp') {
    return false
  }
  const bounds = parseFtypBounds(head)
  if (!bounds) {
    return false
  }

  const majorBrand = asciiSlice(
    head,
    bounds.brandOffset,
    bounds.brandOffset + 4,
  )
  if (OTHER_BRANDS.has(majorBrand) || /^3g[p2]/.test(majorBrand)) {
    return false
  }
  if (MP4_BRANDS.has(majorBrand)) {
    return true
  }
  for (
    let offset = bounds.brandsStart;
    offset + 4 <= bounds.brandsEnd;
    offset += 4
  ) {
    if (MP4_COMPATIBLE_BRANDS.has(asciiSlice(head, offset, offset + 4))) {
      return true
    }
  }
  return false
}
