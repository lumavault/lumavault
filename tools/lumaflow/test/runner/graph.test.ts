import {
  assertNodeId,
  buildFlowGraph,
  defineFlow,
  defineFlowTree,
  type FlowNode,
  type StackDefinition,
} from '#/index'
import { describe, expect, it } from 'vitest'

function makeNode(id: string, parent?: string): FlowNode {
  return {
    id,
    ...(parent !== undefined ? { parent } : {}),
    steps: [{ name: `step-${id}`, run: () => {} }],
  }
}

describe('flow graph validation and target filtering', () => {
  it('builds deterministic preorder traversal and descendant lookups for valid trees', () => {
    const graph = buildFlowGraph([
      makeNode('setup'),
      makeNode('sign-in', 'setup'),
      makeNode('invites', 'setup'),
      makeNode('invite-accept', 'invites'),
      makeNode('invite-revoked', 'invites'),
      makeNode('standalone'),
    ])

    expect(graph.roots.map((n) => n.id)).toEqual(['setup', 'standalone'])
    expect(graph.nodeOrder).toEqual([
      'setup',
      'sign-in',
      'invites',
      'invite-accept',
      'invite-revoked',
      'standalone',
    ])
    expect(graph.getDescendants('setup')).toEqual([
      'sign-in',
      'invites',
      'invite-accept',
      'invite-revoked',
    ])
    expect(graph.getDescendants('invites')).toEqual([
      'invite-accept',
      'invite-revoked',
    ])
    expect(graph.getDescendants('standalone')).toEqual([])
    expect(graph.targetFilter).toBeUndefined()
  })

  it('rejects invalid node ids, duplicate ids, and empty step names', () => {
    expect(() => assertNodeId('')).toThrow(/invalid flow node id/)
    expect(() => assertNodeId('../escape')).toThrow(/invalid flow node id/)
    expect(() => assertNodeId('bad/slash')).toThrow(/invalid flow node id/)
    expect(() => assertNodeId('has space')).toThrow(/invalid flow node id/)
    expect(() => assertNodeId('-leading-dash')).toThrow(/invalid flow node id/)
    expect(() => assertNodeId('a'.repeat(65))).toThrow(/invalid flow node id/)

    expect(() => buildFlowGraph([makeNode('dup'), makeNode('dup')])).toThrow(
      /duplicate flow node id: dup/,
    )

    expect(() =>
      buildFlowGraph([
        {
          id: 'bad-step',
          steps: [{ name: '   ', run: () => {} }],
        },
      ]),
    ).toThrow(/empty name/)
  })

  it('rejects missing parents, self-parents, and multi-node cycles', () => {
    expect(() =>
      buildFlowGraph([makeNode('orphan', 'does-not-exist')]),
    ).toThrow(/unknown parent does-not-exist/)

    expect(() => buildFlowGraph([makeNode('self', 'self')])).toThrow(
      /cannot be its own parent/,
    )

    expect(() =>
      buildFlowGraph([makeNode('a', 'b'), makeNode('b', 'a')]),
    ).toThrow(/cycle detected in flow tree/)

    expect(() =>
      buildFlowGraph([
        makeNode('a', 'c'),
        makeNode('b', 'a'),
        makeNode('c', 'b'),
      ]),
    ).toThrow(/cycle detected in flow tree/)
  })

  it('filters to the exact ancestor chain for one or multiple targets and rejects unknown targets', () => {
    const flows = [
      makeNode('root'),
      makeNode('branch-a', 'root'),
      makeNode('leaf-a1', 'branch-a'),
      makeNode('leaf-a2', 'branch-a'),
      makeNode('branch-b', 'root'),
      makeNode('leaf-b1', 'branch-b'),
    ]

    const single = buildFlowGraph(flows, 'leaf-a1')
    expect(single.nodeOrder).toEqual(['root', 'branch-a', 'leaf-a1'])
    expect(single.targetFilter).toEqual(['leaf-a1'])

    const multi = buildFlowGraph(flows, ['leaf-a1', 'branch-b', 'leaf-a1'])
    expect(multi.nodeOrder).toEqual(['root', 'branch-a', 'leaf-a1', 'branch-b'])
    expect(multi.targetFilter).toEqual(['leaf-a1', 'branch-b'])

    const emptyFilter = buildFlowGraph(flows, [])
    expect(emptyFilter.nodeOrder).toHaveLength(6)
    expect(emptyFilter.targetFilter).toBeUndefined()

    expect(() => buildFlowGraph(flows, 'missing-node')).toThrow(
      /unknown flow target: missing-node/,
    )
    expect(() => buildFlowGraph(flows, '   ')).toThrow(
      /flow target filter cannot be empty/,
    )
  })

  it('preserves strong THandles inference across defineFlow and defineFlowTree', () => {
    interface CustomHandles {
      readonly apiUrl: string
      readonly inboxCount: () => number
    }

    const stack: StackDefinition<CustomHandles> = {
      async start() {
        return {
          services: [],
          handles: {
            apiUrl: 'http://localhost:4000',
            inboxCount: () => 0,
          },
        }
      },
    }

    const setup = defineFlow<CustomHandles>({
      id: 'setup',
      steps: [
        {
          name: 'read handles',
          run({ branch }) {
            const url: string = branch.handles.apiUrl
            const count: number = branch.handles.inboxCount()
            expect(url).toContain('http://')
            expect(count).toBe(0)
          },
        },
      ],
    })

    const tree = defineFlowTree({
      stack,
      flows: [
        setup,
        {
          id: 'child',
          parent: 'setup',
          steps: [
            {
              name: 'inferred handle type',
              run({ branch }) {
                const url: string = branch.handles.apiUrl
                expect(url).toBeDefined()
              },
            },
          ],
        },
      ],
    })

    expect(tree.flows.map((f) => f.id)).toEqual(['setup', 'child'])
  })
})
