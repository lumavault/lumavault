import type { FlowNode, FlowTree } from './types'

export function defineFlow<THandles = Record<string, unknown>>(
  flow: FlowNode<THandles>,
): FlowNode<THandles> {
  return flow
}

export function defineFlowTree<THandles = Record<string, unknown>>(
  tree: FlowTree<THandles>,
): FlowTree<THandles> {
  return tree
}
