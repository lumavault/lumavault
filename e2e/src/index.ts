import { defineFlowTree } from '@lumavault/lumaflow'

import { authMethodFlows } from './flows/auth-methods'
import { inviteFlows } from './flows/invites'
import { setupFlow } from './flows/setup'
import { signInFlow } from './flows/sign-in'
import { createLumaVaultStack } from './stack'

export const flowTree = defineFlowTree({
  stack: createLumaVaultStack(),
  flows: [setupFlow, signInFlow, ...inviteFlows, ...authMethodFlows],
})

export default flowTree
