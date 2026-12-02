import { createAddressGuard, isNonPublicAddress } from '#/lib/addons/address.js'
import { AddonError } from '#/lib/addons/index.js'
import { describe, expect, it } from 'vitest'

describe('isNonPublicAddress', () => {
  it.each([
    '0.0.0.0',
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:8.8.8.8',
    '64:ff9b::a00:1',
    '2002:a00:1::1',
    '2001:db8::1',
    'not-an-ip',
  ])('refuses %s', (address) => {
    expect(isNonPublicAddress(address)).toBe(true)
  })

  it.each(['8.8.8.8', '93.184.216.34', '172.32.0.1', '2606:4700:4700::1111'])(
    'allows %s',
    (address) => {
      expect(isNonPublicAddress(address)).toBe(false)
    },
  )
})

describe('createAddressGuard', () => {
  it('matches hostnames, single addresses, and ranges', () => {
    const guard = createAddressGuard([
      'Addons.LAN.',
      '192.168.1.20',
      '10.0.0.0/8',
      'fd00::/8',
    ])
    expect(guard.allowsHost('addons.lan')).toBe(true)
    expect(guard.allowsHost('other.lan')).toBe(false)
    expect(guard.allowsAddress('192.168.1.20')).toBe(true)
    expect(guard.allowsAddress('192.168.1.21')).toBe(false)
    expect(guard.allowsAddress('10.200.0.1')).toBe(true)
    expect(guard.allowsAddress('fd00::5')).toBe(true)
    expect(guard.allowsAddress('8.8.8.8')).toBe(true)
    expect(guard.allowsAddress('127.0.0.1')).toBe(false)
  })

  it('rejects a malformed range', () => {
    expect(() => createAddressGuard(['10.0.0.0/33'])).toThrow(AddonError)
    expect(() => createAddressGuard(['nope/8'])).toThrow(AddonError)
  })
})
