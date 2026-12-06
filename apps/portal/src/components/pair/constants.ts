export const PAIRING_CODE_LENGTH = 6

// The code renders as two groups of three, like the TV shows it.
export const CODE_GROUP_STARTS = [0, 3] as const
export const CODE_GROUP_SIZE = 3

export interface AppReturnTarget {
  label: string
  url: string
}

// Fixed allowlist of native LumaVault apps that can return from Portal pairing.
export const APP_RETURN_TARGETS: Record<string, AppReturnTarget> = {
  cinema: {
    label: 'LumaVault Cinema',
    url: 'lumavault-cinema://paired',
  },
}
