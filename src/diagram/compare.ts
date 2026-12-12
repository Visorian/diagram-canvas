// Two versions of a diagram as one: every node, group and edge of either. They can be an earlier and
// a later state, or two plans for the same thing. Laid out together, both can be shown in turn
// without anything moving. Whatever differs has a change against the base: added in the current
// version, removed from it, or changed.
import { edgeId } from './format'
import type { Diagram, DiagramEdge, DiagramGroup, DiagramNode, Layout } from './format'

export type Change = 'added' | 'removed' | 'changed'

export interface Comparison {
  // Both versions in one, with the current one's details where they differ.
  union: Diagram
  // By node, group and edge id.
  changes: Map<string, Change>
  // Pinned positions: the current ones, and those of the base for removed nodes.
  layout: Layout
}

export function compare(
  base: { diagram: Diagram; layout: Layout },
  current: { diagram: Diagram; layout: Layout },
): Comparison {
  const changes = new Map<string, Change>()
  const merge = <T>(
    currentItems: T[],
    baseItems: T[],
    key: (item: T) => string,
    differs: (a: T, b: T) => boolean,
  ) => {
    const baseByKey = new Map(baseItems.map((item) => [key(item), item]))
    const currentKeys = new Set(currentItems.map((item) => key(item)))
    for (const item of currentItems) {
      const before = baseByKey.get(key(item))
      if (before === undefined) {
        changes.set(key(item), 'added')
      } else if (differs(before, item)) {
        changes.set(key(item), 'changed')
      }
    }
    // Keep each run of removed items after its preceding survivor, even when survivors moved.
    const removed = new Map<string | undefined, T[]>()
    let previous: string | undefined
    for (const item of baseItems) {
      const id = key(item)
      if (currentKeys.has(id)) {
        previous = id
      } else {
        changes.set(id, 'removed')
        const run = removed.get(previous) ?? []
        run.push(item)
        removed.set(previous, run)
      }
    }
    const merged = removed.get(undefined) ?? []
    for (const item of currentItems) {
      merged.push(item)
      for (const other of removed.get(key(item)) ?? []) {
        merged.push(other)
      }
    }
    return merged
  }

  const nodes = merge<DiagramNode>(
    current.diagram.nodes,
    base.diagram.nodes,
    (node) => node.id,
    (a, b) => a.label !== b.label || a.kind !== b.kind || a.group !== b.group,
  )
  const groups = merge<DiagramGroup>(
    current.diagram.groups,
    base.diagram.groups,
    (group) => group.id,
    (a, b) => a.label !== b.label || Boolean(a.outer) !== Boolean(b.outer) || a.parent !== b.parent,
  )
  const edges = merge<DiagramEdge>(
    current.diagram.edges,
    base.diagram.edges,
    edgeId,
    (a, b) => a.label !== b.label || Boolean(a.animated) !== Boolean(b.animated),
  )
  const removedPins = Object.entries(base.layout).filter(([id]) => changes.get(id) === 'removed')
  return {
    union: { ...current.diagram, nodes, groups, edges, errors: [] },
    changes,
    layout: { ...Object.fromEntries(removedPins), ...current.layout },
  }
}
