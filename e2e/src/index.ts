import { defineFlowTree } from '@lumavault/lumaflow'

import { setupFlow } from './flows/setup'
import { signInFlow } from './flows/sign-in'
import { createLumaVaultStack } from './stack'

export const flowTree = defineFlowTree({
  stack: createLumaVaultStack(),
  flows: [setupFlow, signInFlow],
})

export default flowTree
