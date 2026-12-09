import { loadConfig } from '#/config.js'
import { TEST_ENV } from '#test/support/context.js'
import { describe, expect, it } from 'vitest'

const secret = 'x'.repeat(32)
const prod = {
  ...TEST_ENV,
  NODE_ENV: 'production',
  LUMAVAULT_TICKET_SECRET: secret,
  LUMAVAULT_SERVICE_KEY: secret,
  BETTER_AUTH_SECRET: secret,
  LUMAVAULT_RELAY_SECRET: secret,
  SMTP_URL: 'smtp://mail.example.com',
}

describe('loadConfig listen address', () => {
  it('listens on loopback unless HOST says otherwise', () => {
    expect(loadConfig(TEST_ENV).host).toBe('127.0.0.1')
    expect(loadConfig({ ...TEST_ENV, HOST: '0.0.0.0' }).host).toBe('0.0.0.0')
  })
})

describe('loadConfig trusted proxies', () => {
  it('trusts nobody by default in development', () => {
    const list = loadConfig(TEST_ENV).trustProxy
    expect(list.check('127.0.0.1', 'ipv4')).toBe(false)
  })

  it('accepts a list of IPs and CIDR subnets', () => {
    const list = loadConfig({
      ...TEST_ENV,
      LUMAVAULT_TRUSTED_PROXIES: ' 172.30.0.10 , 10.1.0.0/16,::1 ',
    }).trustProxy
    expect(list.check('172.30.0.10', 'ipv4')).toBe(true)
    expect(list.check('172.30.0.11', 'ipv4')).toBe(false)
    expect(list.check('10.1.200.3', 'ipv4')).toBe(true)
    expect(list.check('::1', 'ipv6')).toBe(true)
  })

  it('refuses entries that are not an IP or subnet', () => {
    for (const bad of ['caddy', '10.0.0.0/33', '10.0.0.0/x', '1.2.3.4/8/8']) {
      expect(() =>
        loadConfig({ ...TEST_ENV, LUMAVAULT_TRUSTED_PROXIES: bad }),
      ).toThrow(/LUMAVAULT_TRUSTED_PROXIES: not an IP address or CIDR subnet/)
    }
  })

  it('is required outside development', () => {
    expect(() => loadConfig(prod)).toThrow(
      /LUMAVAULT_TRUSTED_PROXIES: required outside development/,
    )
    expect(() =>
      loadConfig({ ...prod, LUMAVAULT_TRUSTED_PROXIES: '  ' }),
    ).toThrow(/LUMAVAULT_TRUSTED_PROXIES: required outside development/)
    const config = loadConfig({
      ...prod,
      LUMAVAULT_TRUSTED_PROXIES: '172.30.0.10',
    })
    expect(config.trustProxy.check('172.30.0.10', 'ipv4')).toBe(true)
  })
})

describe('loadConfig status token', () => {
  const withProxy = { ...prod, LUMAVAULT_TRUSTED_PROXIES: '172.30.0.10' }

  it('is off when unset or blank', () => {
    expect(loadConfig(withProxy).statusToken).toBeUndefined()
    expect(
      loadConfig({ ...withProxy, LUMAVAULT_STATUS_TOKEN: '  ' }).statusToken,
    ).toBeUndefined()
  })

  it('needs a long secret outside tests', () => {
    expect(() =>
      loadConfig({ ...withProxy, LUMAVAULT_STATUS_TOKEN: 'short' }),
    ).toThrow(/LUMAVAULT_STATUS_TOKEN: must be at least 32 bytes/)
    expect(
      loadConfig({ ...withProxy, LUMAVAULT_STATUS_TOKEN: secret }).statusToken,
    ).toBe(secret)
  })
})
