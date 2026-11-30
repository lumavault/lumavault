import { defineFlowTree } from '@lumavault/lumaflow'

import { inviteFlows } from './flows/invites'
import { setupFlow } from './flows/setup'
import { signInFlow } from './flows/sign-in'
import { createLumaVaultStack } from './stack'

export const flowTree = defineFlowTree({
  stack: createLumaVaultStack(),
  flows: [setupFlow, signInFlow, ...inviteFlows],
})

export default flowTree
