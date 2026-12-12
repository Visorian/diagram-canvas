import { graphlib, layout } from '@dagrejs/dagre'
import type { EdgeLabel, GraphLabel, NodeLabel } from '@dagrejs/dagre'

import { addLoops, withoutStraightBends } from './connections'
import { edgeId } from './format'
import type { Diagram, DiagramEdge, Layout, Position } from './format'
import {
  architectureGrid,
  flowGrid,
  sequenceGrid,
  groupHeader,
  groupPadding,
  headerGap,
  layerSeparation,
  nodeSize,
} from './grid'
import type { AutoLayout, Box, Connection, Extra } from './grid'

export { nodeSize } from './grid'
export type { AutoLayout, Box, Connection } from './grid'

// Distance of a back edge from the side of the node it passes, half the space between two nodes.
const nodeClearance = 24

// Architecture diagrams are placed by their groups, and sequences as columns of nodes and rows of
// edges. Flows are layered top-down along the edges, keeping the declaration order within a layer,
// and back edges, which close a cycle, don't count for the layers. With groups, a flow gets a grid
// of group columns, without them a layered layout. `extra` widens channels of the grids.
export function autoLayout(diagram: Diagram, extra: Extra = {}): AutoLayout {
  if (diagram.layout === 'architecture') {
    return architectureGrid(diagram, 48, extra)
  }
  if (diagram.layout === 'sequence') {
    return sequenceGrid(diagram)
  }
  return diagram.nodes.some((node) => node.group !== undefined)
    ? flowGrid(diagram, extra)
    : layeredLayout(diagram)
}

// Without groups, an edge is a back edge when its target comes first in the file and reaches its
// source. Every cycle has such an edge, so the other edges form no cycle.
function backEdgesByOrder(diagram: Diagram) {
  const order = new Map(diagram.nodes.map((node, index) => [node.id, index]))
  const successors = Map.groupBy(diagram.edges, (edge) => edge.source)
  const reaches = (from: string, to: string) => {
    const seen = new Set([from])
    for (const id of seen) {
      if (id === to) {
        return true
      }
      for (const edge of successors.get(id) ?? []) {
        seen.add(edge.target)
      }
    }
    return false
  }
  return (edge: DiagramEdge) =>
    (order.get(edge.target) ?? 0) <= (order.get(edge.source) ?? 0) &&
    reaches(edge.target, edge.source)
}

// Center parallel steps on the node. Keep the ports inside the node even for a large fan.
export function parallelOffsets(edges: DiagramEdge[], preferredPitch: number): Map<string, number> {
  const offsets = new Map<string, number>()
  for (const parallel of Map.groupBy(edges, ({ source, target }) =>
    edgeId({ source, target }),
  ).values()) {
    const last = parallel.length - 1
    if (last > 0) {
      const pitch = Math.min(preferredPitch, (nodeSize.width - 32) / last)
      for (const [index, edge] of parallel.entries()) {
        offsets.set(edgeId(edge), (index - last / 2) * pitch)
      }
    }
  }
  return offsets
}

// Keys get a prefix because graphlib stores nodes in a plain object, which would move numeric ids to
// the front. Parallel edges are edges of their own for dagre, named by their id; loops aren't
// layered at all. Without grouped nodes no group gets a box, as in the flow grid, so edges from or
// to a group have nothing to attach to and are left out.
function layeredLayout(diagram: Diagram): AutoLayout {
  const ids = new Set(diagram.nodes.map((node) => node.id))
  const edges = diagram.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target))
  // A short label should fit between two parallel steps.
  const offsets = parallelOffsets(edges, 64)
  const isBack = backEdgesByOrder({ ...diagram, edges })
  const graph = new graphlib.Graph<GraphLabel, NodeLabel, EdgeLabel>({ multigraph: true })
  graph.setGraph({ rankdir: 'TB', nodesep: 48, ranksep: layerSeparation })
  for (const node of diagram.nodes) {
    graph.setNode(`n${node.id}`, { ...nodeSize })
  }
  const laidOut = edges
    .filter((edge) => edge.source !== edge.target)
    .map((edge) => {
      const back = isBack(edge)
      const [from, to] = back ? [edge.target, edge.source] : [edge.source, edge.target]
      graph.setEdge(`n${from}`, `n${to}`, {}, edgeId(edge))
      return { edge, from, to, back }
    })
  layout(graph, { disableOptimalOrderHeuristic: true })
  const center = (id: string): Position => {
    const { x, y } = graph.node(`n${id}`)
    if (x === undefined || y === undefined) {
      throw new Error(`dagre laid out no position for node ${id}`)
    }
    return [x, y]
  }
  const corner = (id: string): Position => {
    const [x, y] = center(id)
    return [x - nodeSize.width / 2, y - nodeSize.height / 2]
  }
  const positions = Object.fromEntries(
    diagram.nodes.map((node): [string, Position] => [node.id, corner(node.id)]),
  )
  const layers = new Set(diagram.nodes.map((node) => center(node.id)[1]))
  const connections: Record<string, Connection> = {}
  for (const { edge, from, to, back } of laidOut) {
    // dagre gives a long edge a dummy node in every layer it passes and a point in every gap.
    const dummies = (graph.edge(`n${from}`, `n${to}`, edgeId(edge)).points ?? [])
      .slice(1, -1)
      .map(({ x, y }): Position => [x, y])
    if (back) {
      dummies.reverse()
    }
    const connection = layeredEdge(
      center(edge.source),
      center(edge.target),
      dummies,
      layers,
      offsets.get(edgeId(edge)),
    )
    if (connection) {
      connections[edgeId(edge)] = {
        ...connection,
        source: corner(edge.source),
        target: corner(edge.target),
      }
    }
  }
  addLoops(connections, edges, (id) => {
    const [x, y] = corner(id)
    return { box: { x, y, ...nodeSize }, slot: 'single' }
  })
  return { positions, connections, groups: [] }
}

// A long edge holds the x of its dummy nodes through every layer it passes and bends in the gaps.
// A back edge leaves below its source, passes it on the side of its dummy nodes, and does the same
// around its target to enter from above. A single forward edge to the next layer uses the canvas's
// plain step. Parallel ones need separate ports and tracks in both the editor and the SVG.
function layeredEdge(
  [sourceX, sourceY]: Position,
  [targetX, targetY]: Position,
  dummies: Position[],
  layers: Set<number>,
  offset: number | undefined,
): Pick<Connection, 'points' | 'label'> | undefined {
  const stops = dummies.map(([x, y]): Stop => (layers.has(y) ? { layer: x } : { gap: y }))
  const passed = stops.flatMap((stop) => ('layer' in stop ? [stop.layer] : []))
  const [firstPassed] = passed
  const lastPassed = passed.at(-1)
  if (firstPassed === undefined || lastPassed === undefined) {
    const middle = (sourceY + targetY) / 2
    if (targetY < sourceY) {
      // A return between adjacent layers bends beside each node and crosses in the gap.
      const side = Math.sign(targetX - sourceX) || 1
      const start = sourceX + (side * nodeSize.width) / 2
      const end = targetX + (side * nodeSize.width) / 2
      const shift = (offset ?? 0) / 4
      const a = start + side * (nodeClearance + shift)
      const b = end + side * (nodeClearance + shift)
      const y = middle + shift
      return {
        points: withoutStraightBends([
          [start, sourceY + shift],
          [a, sourceY + shift],
          [a, y],
          [b, y],
          [b, targetY - shift],
          [end, targetY - shift],
        ]),
        label: [(a + b) / 2, y],
      }
    }
    if (offset === undefined) {
      return undefined
    }
    const a = sourceX + offset
    const b = targetX + offset
    const y = middle - (Math.sign(b - a) * offset) / 4
    return {
      points: withoutStraightBends([
        [a, sourceY + nodeSize.height / 2],
        [a, y],
        [b, y],
        [b, targetY - nodeSize.height / 2],
      ]),
      label: [(a + b) / 2, y],
    }
  }
  const gaps = stops.filter((stop) => 'gap' in stop)
  const labelGap = gaps[Math.floor(gaps.length / 2)]
  const half = nodeSize.height / 2
  if (targetY < sourceY) {
    const beside = (x: number, toward: number) =>
      x + Math.sign(toward - x || 1) * (nodeSize.width / 2 + nodeClearance)
    stops.unshift(
      { gap: sourceY + half + layerSeparation / 2 },
      { layer: beside(sourceX, firstPassed) },
    )
    stops.push(
      { layer: beside(targetX, lastPassed) },
      { gap: targetY - half - layerSeparation / 2 },
    )
  }
  stops.push({ layer: targetX })
  const points: Position[] = [[sourceX, sourceY + half]]
  let x = sourceX
  let bend: number | undefined
  let label: Position | undefined
  let beforeLabel: number | undefined
  for (const stop of stops) {
    if ('gap' in stop) {
      bend = stop.gap
      if (stop === labelGap) {
        beforeLabel = x
      }
      continue
    }
    if (stop.layer !== x) {
      if (bend === undefined) {
        return undefined
      }
      points.push([x, bend], [stop.layer, bend])
    }
    if (beforeLabel !== undefined && labelGap && !label) {
      label = [(beforeLabel + stop.layer) / 2, labelGap.gap]
    }
    x = stop.layer
  }
  points.push([targetX, targetY - half])
  return label && { points: withoutStraightBends(points), label }
}

// A layer the edge passes at x `layer`, or a gap at y `gap` where it may bend.
type Stop = { layer: number } | { gap: number }

// The box of each group on the canvas: as laid out, grown to hold the members the user moved. A
// group whose members all moved just surrounds them. A member of a group inside the group counts
// too, with room for both borders.
export function groupBoxes(
  diagram: Diagram,
  auto: AutoLayout,
  pinned: Layout,
): AutoLayout['groups'] {
  if (Object.keys(pinned).length === 0) {
    return auto.groups
  }
  const parentOf = new Map(diagram.groups.map((group) => [group.id, group.parent]))
  return auto.groups.map(({ id, box }) => {
    const members = diagram.nodes.flatMap((node) => {
      if (node.group === id) {
        return [{ node, levels: 1 }]
      }
      if (node.group !== undefined && parentOf.get(node.group) === id) {
        return [{ node, levels: 2 }]
      }
      return []
    })
    const moved = members.flatMap(({ node, levels }) => {
      const position = pinned[node.id]
      if (!position) {
        return []
      }
      const [x, y] = position
      const side = levels * groupPadding
      const top = levels * (groupHeader + headerGap)
      return [
        {
          x: x - side,
          y: y - top,
          width: nodeSize.width + 2 * side,
          height: nodeSize.height + top + side,
        },
      ]
    })
    const allMoved = members.length > 0 && moved.length === members.length
    return { id, box: union(allMoved ? moved : [box, ...moved]) }
  })
}

function union(boxes: Box[]): Box {
  const left = Math.min(...boxes.map((box) => box.x))
  const top = Math.min(...boxes.map((box) => box.y))
  const right = Math.max(...boxes.map((box) => box.x + box.width))
  const bottom = Math.max(...boxes.map((box) => box.y + box.height))
  return { x: left, y: top, width: right - left, height: bottom - top }
}
