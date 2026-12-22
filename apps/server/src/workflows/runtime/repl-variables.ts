import { parseJsonText } from "@arden-hq/protocol/common"
import { Schema } from "effect"
import type { QuickJSContext, QuickJSHandle, QuickJSRuntime } from "quickjs-emscripten"
import { RESERVED_REPL_NAMES } from "./repl-transform.js"

const VARIABLE_BUDGET_MS = 2_000

const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

export interface ReplVariables {
  readonly saved: ReadonlyMap<string, string>
  readonly unsaved: ReadonlySet<string>
}

export type ReplVariableChanges = ReadonlyMap<string, string | undefined>

export interface ReplVariableStore {
  readonly save: () => Promise<ReplVariables | undefined>
  readonly apply: (changes: ReplVariableChanges) => Promise<ReadonlyArray<string>>
  readonly dispose: () => void
}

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

export const encodeReplVariables = ({ saved, unsaved }: ReplVariables): string =>
  JSON.stringify({
    saved: [...namesByGraph(saved)].map(([graph, names]) => [names, graph] as const),
    unsaved: [...unsaved]
  } satisfies typeof StoredVariables.Type)

export const decodeReplVariables = (json: string): ReplVariables => {
  const stored = decodeStored(parseJsonText(json))
  return {
    saved: new Map(stored.saved.flatMap(([names, graph]) => names.map((name) => [name, graph]))),
    unsaved: new Set(stored.unsaved)
  }
}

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

const VARIABLE_STORE_PROGRAM = `
(() => {
  "use strict";
  const root = globalThis;
  const reserved = new Set(${JSON.stringify([...RESERVED_REPL_NAMES])});
  const { stringify, parse } = JSON;
  const { getPrototypeOf, keys, defineProperty, create, getOwnPropertyDescriptor: describe } = Object;
  const { isArray } = Array;
  const { ownKeys, construct } = Reflect;
  const SeenMap = Map, SeenSet = Set, Marked = WeakMap, Source = Function.prototype.toString;
  const Pattern = RegExp, Instant = Date, Big = BigInt, Bytes = Uint8Array, Buffer = ArrayBuffer;
  const bufferOf = Object.getOwnPropertyDescriptor(getPrototypeOf(Bytes.prototype), "buffer").get;
  const getTime = Instant.prototype.getTime;
  const evaluate = eval;
  const plain = Object.prototype, list = Array.prototype;
  const arrays = [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array,
    Uint32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array];
  const errors = [Error, TypeError, RangeError, SyntaxError, ReferenceError, URIError, EvalError];
  const topLevel = new Marked();
  defineProperty(root, "__ardenTopLevel", { value: (value, parent) => { topLevel.set(value, parent); return value; } });
  const refuse = () => { throw new TypeError("not saveable"); };
  const dataOnly = (value) => {
    const names = keys(value);
    if (ownKeys(value).length !== names.length) refuse();
    for (const name of names) if (!("value" in describe(value, name))) refuse();
    return names;
  };
  const OWNER = 2 ** 32;
  let seen = new SeenMap(), order = [], added = [], pending = false;
  const save = (name) => {
    if (pending) for (const value of added) seen.delete(value);
    pending = true;
    added = [];
    const owner = order.push(name) - 1;
    const owners = new SeenSet();
    const put = (value) => {
      switch (typeof value) {
        case "string":
        case "boolean": return value;
        case "undefined": return [0];
        case "number":
          return value - value === 0 && !(value === 0 && 1 / value < 0)
            ? value
            : [1, value === 0 ? "-0" : String(value)];
        case "bigint": return [2, String(value)];
        case "symbol": return refuse();
      }
      if (value === null) return null;
      const known = seen.get(value);
      if (known !== undefined) {
        const from = Math.floor(known / OWNER);
        if (from === owner) return [3, known % OWNER];
        owners.add(order[from]);
        return [3, known % OWNER, order[from]];
      }
      seen.set(value, owner * OWNER + added.length);
      added.push(value);
      if (typeof value === "function") {
        if (!topLevel.has(value) || keys(value).length > 0) refuse();
        if (value.prototype && keys(value.prototype).length > 0) refuse();
        const base = getPrototypeOf(value);
        return topLevel.has(base)
          ? [4, value.name, Source.call(value), topLevel.get(value), put(base)]
          : [4, value.name, Source.call(value)];
      }
      const proto = getPrototypeOf(value);
      if (proto === list && isArray(value)) {
        const items = [];
        let present = 0;
        for (let i = 0; i < value.length; i++) {
          if (i in value) { present++; items.push(put(value[i])); }
          else items.push([5]);
        }
        const node = [6, items];
        const names = keys(value);
        if (ownKeys(value).length !== names.length + 1) refuse();
        for (let i = present; i < names.length; i++) node.push(names[i], put(value[names[i]]));
        return node;
      }
      if (proto === plain || proto === null) {
        const node = [proto === null ? 8 : 7];
        for (const key of dataOnly(value)) node.push(key, put(value[key]));
        return node;
      }
      if (proto === Instant.prototype) return dataOnly(value).length ? refuse() : [9, getTime.call(value)];
      if (proto === Pattern.prototype) return keys(value).length ? refuse() : [10, value.source, value.flags, value.lastIndex];
      if (proto === SeenMap.prototype) {
        if (dataOnly(value).length) refuse();
        const node = [11];
        SeenMap.prototype.forEach.call(value, (item, key) => { node.push(put(key), put(item)); });
        return node;
      }
      if (proto === SeenSet.prototype) {
        if (dataOnly(value).length) refuse();
        const node = [12];
        SeenSet.prototype.forEach.call(value, (item) => { node.push(put(item)); });
        return node;
      }
      if (proto === Buffer.prototype) {
        const bytes = new Bytes(value);
        let text = "";
        for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
        return [13, text];
      }
      const kind = arrays.findIndex((type) => proto === type.prototype);
      if (kind !== -1) return [14, kind, put(bufferOf.call(value)), value.byteOffset, value.length];
      const failure = errors.findIndex((type) => proto === type.prototype);
      if (failure !== -1) {
        if (keys(value).length || "cause" in value) refuse();
        return [15, failure, value.message, String(value.stack ?? "")];
      }
      return refuse();
    };
    const node = stringify(put(root[name]));
    pending = false;
    return stringify([...owners]) + "\\n" + node;
  };
  const decode = (entry, loaded) => {
    const seen = [];
    const keep = (value) => { seen.push(value); return value; };
    const fill = (target, node, from) => {
      for (let i = from; i < node.length; i += 2)
        defineProperty(target, node[i], { value: take(node[i + 1]), writable: true, enumerable: true, configurable: true });
      return target;
    };
    const take = (node) => {
      if (typeof node !== "object" || node === null) return node;
      switch (node[0]) {
        case 0: return undefined;
        case 1: return Number(node[1]);
        case 2: return Big(node[1]);
        case 3: {
          if (node.length === 2) return seen[node[1]];
          const from = loaded.get(node[2]);
          return from === undefined ? refuse() : from.seen[node[1]];
        }
        case 4: {
          const slot = seen.push(undefined) - 1;
          const base = node.length === 5 ? take(node[4]) : undefined;
          const value = base === undefined
            ? evaluate('"use strict"; (' + node[2] + "\\n)")
            : evaluate('"use strict"; ((' + node[3] + ") => (" + node[2] + "\\n))")(base);
          defineProperty(value, "name", { value: node[1], configurable: true });
          topLevel.set(value, node[3]);
          return (seen[slot] = value);
        }
        case 6: {
          const value = keep([]);
          value.length = node[1].length;
          for (let i = 0; i < node[1].length; i++) {
            const item = node[1][i];
            if (!(isArray(item) && item[0] === 5)) value[i] = take(item);
          }
          return fill(value, node, 2);
        }
        case 7: return fill(keep({}), node, 1);
        case 8: return fill(keep(create(null)), node, 1);
        case 9: return keep(new Instant(node[1] ?? NaN));
        case 10: {
          const value = keep(new Pattern(node[1], node[2]));
          value.lastIndex = node[3];
          return value;
        }
        case 11: {
          const value = keep(new SeenMap());
          for (let i = 1; i < node.length; i += 2) value.set(take(node[i]), take(node[i + 1]));
          return value;
        }
        case 12: {
          const value = keep(new SeenSet());
          for (let i = 1; i < node.length; i++) value.add(take(node[i]));
          return value;
        }
        case 13: {
          const bytes = new Bytes(node[1].length);
          for (let i = 0; i < bytes.length; i++) bytes[i] = node[1].charCodeAt(i);
          return keep(bytes.buffer);
        }
        case 14: {
          const slot = seen.push(undefined) - 1;
          return (seen[slot] = construct(arrays[node[1]], [take(node[2]), node[3], node[4]]));
        }
        case 15: {
          const value = keep(new errors[node[1]](node[2]));
          defineProperty(value, "stack", { value: node[3], writable: true, configurable: true });
          return value;
        }
      }
    };
    return { value: take(entry), seen };
  };
  const load = (graph, wanted) => {
    const loaded = new SeenMap();
    const failed = [];
    const chosen = new SeenSet(parse(wanted));
    for (const [name, node] of parse(graph)) {
      try {
        const entry = decode(node, loaded);
        if (chosen.has(name)) root[name] = entry.value;
        loaded.set(name, entry);
      } catch {
        if (chosen.has(name)) failed.push(name);
      }
    }
    return stringify(failed);
  };
  return {
    names: () => stringify(keys(root).filter((name) => !name.startsWith("__") && !reserved.has(name)).sort()),
    forget: () => { seen = new SeenMap(); order = []; added = []; pending = false; },
    save,
    load,
    remove: (name) => { delete root[name]; }
  };
})()
`

const decodeNames = Schema.decodeUnknownSync(Schema.Array(Schema.String))

export const installReplVariableStore = (
  runtime: QuickJSRuntime,
  context: QuickJSContext
): ReplVariableStore => {
  const program = context.unwrapResult(context.evalCode(VARIABLE_STORE_PROGRAM, "variables.js"))
  const names = context.getProp(program, "names")
  const forget = context.getProp(program, "forget")
  const save = context.getProp(program, "save")
  const load = context.getProp(program, "load")
  const remove = context.getProp(program, "remove")
  program.dispose()

  const call = (fn: QuickJSHandle, args: ReadonlyArray<string>): string | undefined => {
    const handles: QuickJSHandle[] = []
    try {
      for (const arg of args) handles.push(context.newString(arg))
      const result = context.callFunction(fn, context.undefined, ...handles)
      if (result.error !== undefined) {
        result.error.dispose()
        return undefined
      }
      const text = context.typeof(result.value) === "string" ? context.getString(result.value) : ""
      result.value.dispose()
      return text
    } catch {
      return undefined
    } finally {
      for (const handle of handles) handle.dispose()
    }
  }

  const bounded = <A>(transfer: () => A): A => {
    const deadline = performance.now() + VARIABLE_BUDGET_MS
    runtime.setInterruptHandler(() => performance.now() >= deadline)
    try {
      return transfer()
    } finally {
      runtime.removeInterruptHandler()
    }
  }

  return {
    save: async () => {
      const listed = bounded(() => call(names, []))
      if (listed === undefined) return undefined
      const nodes = new Map<string, string>()
      const unsaved = new Set<string>()
      const groups = new Map<string, ReadonlySet<string>>()
      try {
        for (const name of decodeNames(parseJsonText(listed))) {
          await nextTurn()
          const text = bounded(() => call(save, [name]))
          if (text === undefined) {
            unsaved.add(name)
            continue
          }
          const split = text.indexOf("\n")
          const owners = decodeNames(parseJsonText(text.slice(0, split)))
          nodes.set(name, text.slice(split + 1))
          const group = new Set([
            ...owners.flatMap((owner) => [...(groups.get(owner) ?? [])]),
            name
          ])
          for (const member of group) groups.set(member, group)
        }
      } finally {
        call(forget, [])
      }
      const saved = new Map<string, string>()
      for (const group of new Set(groups.values())) {
        const graph = `[${[...group]
          .sort()
          .map((name) => `[${JSON.stringify(name)},${nodes.get(name)}]`)
          .join(",")}]`
        for (const name of group) saved.set(name, graph)
      }
      return { saved, unsaved }
    },
    apply: async (changes) => {
      const failed: string[] = []
      const wanted: Array<readonly [string, string]> = []
      for (const [name, graph] of changes) {
        if (graph !== undefined) wanted.push([name, graph])
        else if (call(remove, [name]) === undefined) failed.push(name)
      }
      for (const [graph, group] of namesByGraph(wanted)) {
        await nextTurn()
        const refused = bounded(() => call(load, [graph, JSON.stringify(group)]))
        const lost = refused === undefined ? group : decodeNames(parseJsonText(refused))
        for (const name of lost) call(remove, [name])
        failed.push(...lost)
      }
      return failed
    },
    dispose: () => {
      for (const handle of [names, forget, save, load, remove]) handle.dispose()
    }
  }
}
