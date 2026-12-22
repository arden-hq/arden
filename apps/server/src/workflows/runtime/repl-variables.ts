import { parseJsonText } from "@arden-hq/protocol/common"
import { Schema } from "effect"
import type { PackedReplChanges, PackedReplVariables } from "./repl-variable-store.js"

export interface ReplVariables {
  readonly saved: ReadonlyMap<string, string>
  readonly unsaved: ReadonlySet<string>
}

export type ReplVariableChanges = ReadonlyMap<string, string | undefined>

export interface MergedReplVariables {
  readonly variables: ReplVariables
  readonly lost: ReadonlyArray<string>
}

export const NO_REPL_VARIABLES: ReplVariables = { saved: new Map(), unsaved: new Set() }

const StoredVariables = Schema.Struct({
  saved: Schema.Array(Schema.Tuple([Schema.Array(Schema.String), Schema.String])),
  unsaved: Schema.Array(Schema.String)
})
const decodeStored = Schema.decodeUnknownSync(StoredVariables)

const namesByGraph = (
  entries: Iterable<readonly [string, string]>
): ReadonlyMap<string, ReadonlyArray<string>> => {
  const graphs = new Map<string, string[]>()
  for (const [name, graph] of entries) {
    const names = graphs.get(graph)
    if (names === undefined) graphs.set(graph, [name])
    else names.push(name)
  }
  return graphs
}

const packReplVariables = ({ saved, unsaved }: ReplVariables): PackedReplVariables => ({
  saved: [...namesByGraph(saved)].map(([graph, names]) => [names, graph]),
  unsaved: [...unsaved]
})

export const unpackReplVariables = ({ saved, unsaved }: PackedReplVariables): ReplVariables => ({
  saved: new Map(saved.flatMap(([names, graph]) => names.map((name) => [name, graph]))),
  unsaved: new Set(unsaved)
})

export const packReplVariableChanges = (changes: ReplVariableChanges): PackedReplChanges => {
  const kept: Array<readonly [string, string]> = []
  const removed: string[] = []
  for (const [name, graph] of changes) {
    if (graph === undefined) removed.push(name)
    else kept.push([name, graph])
  }
  return { removed, saved: [...namesByGraph(kept)].map(([graph, names]) => [names, graph]) }
}

export const encodeReplVariables = (variables: ReplVariables): string =>
  JSON.stringify(packReplVariables(variables) satisfies typeof StoredVariables.Type)

export const decodeReplVariables = (json: string): ReplVariables =>
  unpackReplVariables(decodeStored(parseJsonText(json)))

export const lostVariablesNote = (lost: ReadonlyArray<string>): string | undefined =>
  lost.length === 0
    ? undefined
    : `Note: these variables could not be carried over, so set them again: ${lost.join(", ")}.`

export const withoutReplVariables = (
  { saved, unsaved }: ReplVariables,
  names: ReadonlyArray<string>
): ReplVariables => {
  const gone = new Set(names)
  return {
    saved: new Map([...saved].filter(([name]) => !gone.has(name))),
    unsaved: new Set([...unsaved].filter((name) => !gone.has(name)))
  }
}

export const replVariableChanges = (
  from: ReplVariables,
  to: ReplVariables
): ReplVariableChanges => {
  const changes = new Map<string, string | undefined>()
  for (const [name, json] of to.saved) if (from.saved.get(name) !== json) changes.set(name, json)
  for (const name of from.saved.keys())
    if (!to.saved.has(name) && !to.unsaved.has(name)) changes.set(name, undefined)
  return changes
}

export const mergeReplVariables = ({
  base,
  into,
  from
}: {
  readonly base: ReplVariables
  readonly into: ReplVariables
  readonly from: ReplVariables
}): MergedReplVariables => {
  const saved = new Map(into.saved)
  const lost = [...from.unsaved].filter(
    (name) => !base.unsaved.has(name) && !into.unsaved.has(name)
  )
  const changes = replVariableChanges(base, from)
  const isTaken = (name: string): boolean =>
    into.unsaved.has(name) || into.saved.get(name) !== base.saved.get(name)
  const taken = new Set([...changes].filter(([name]) => isTaken(name)).map(([, graph]) => graph))
  for (const [name, graph] of changes) {
    if (graph === undefined ? isTaken(name) : taken.has(graph)) {
      if (into.unsaved.has(name) || into.saved.get(name) !== graph) lost.push(name)
      continue
    }
    if (graph === undefined) saved.delete(name)
    else saved.set(name, graph)
  }
  return { variables: { saved, unsaved: into.unsaved }, lost }
}
