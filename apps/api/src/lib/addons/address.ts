import { BlockList, isIP } from 'node:net'

import {
  BLOCKED_GLOBAL_IPV6_SUBNETS,
  BLOCKED_IPV4_SUBNETS,
  GLOBAL_IPV6_SUBNET,
} from './constants.js'
import { AddonError } from './types.js'

const blockedIpv4 = new BlockList()
for (const [network, prefix] of BLOCKED_IPV4_SUBNETS) {
  blockedIpv4.addSubnet(network, prefix, 'ipv4')
}

const globalIpv6 = new BlockList()
globalIpv6.addSubnet(GLOBAL_IPV6_SUBNET[0], GLOBAL_IPV6_SUBNET[1], 'ipv6')

const blockedGlobalIpv6 = new BlockList()
for (const [network, prefix] of BLOCKED_GLOBAL_IPV6_SUBNETS) {
  blockedGlobalIpv6.addSubnet(network, prefix, 'ipv6')
}

/** True when an IP address is not reachable on the public internet. */
export function isNonPublicAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) {
    return blockedIpv4.check(address, 'ipv4')
  }
  if (family === 6) {
    return (
      !globalIpv6.check(address, 'ipv6') ||
      blockedGlobalIpv6.check(address, 'ipv6')
    )
  }
  return true
}

/** Decides which hosts and addresses add-on calls may reach. */
export interface AddressGuard {
  /** True when the hostname is on the allow-list, so any address it resolves to is fine. */
  allowsHost(hostname: string): boolean
  /** True when a resolved address is public or on the allow-list. */
  allowsAddress(address: string): boolean
}

export function createAddressGuard(allowList: string[] = []): AddressGuard {
  const hosts = new Set<string>()
  const addresses = new BlockList()

  for (const raw of allowList) {
    const entry = normalizeHostname(raw)
    if (!entry) {
      continue
    }
    const slash = entry.indexOf('/')
    if (slash >= 0) {
      const network = entry.slice(0, slash)
      const prefix = Number(entry.slice(slash + 1))
      const family = isIP(network)
      const maxPrefix = family === 4 ? 32 : 128
      if (
        !family ||
        !Number.isInteger(prefix) ||
        prefix < 0 ||
        prefix > maxPrefix
      ) {
        throw new AddonError('invalid', `Invalid allow-list range: ${raw}`)
      }
      addresses.addSubnet(network, prefix, family === 4 ? 'ipv4' : 'ipv6')
    } else if (isIP(entry)) {
      addresses.addAddress(entry, isIP(entry) === 4 ? 'ipv4' : 'ipv6')
    } else {
      hosts.add(entry)
    }
  }

  return {
    allowsHost(hostname) {
      return hosts.has(normalizeHostname(hostname))
    },
    allowsAddress(address) {
      const family = isIP(address)
      if (!family) {
        return false
      }
      return (
        !isNonPublicAddress(address) ||
        addresses.check(address, family === 4 ? 'ipv4' : 'ipv6')
      )
    },
  }
}

/** Lowercases a hostname and drops IPv6 brackets and a trailing root dot. */
export function normalizeHostname(hostname: string): string {
  let host = hostname.trim().toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1)
  }
  return host.endsWith('.') ? host.slice(0, -1) : host
}
