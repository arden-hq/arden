import { parseJsonText } from "@arden-hq/std/json-text"
import type { QuickJSContext, QuickJSHandle, QuickJSRuntime } from "quickjs-emscripten"
import { RESERVED_REPL_NAMES } from "./repl-names.js"

const VARIABLE_BUDGET_MS = 2_000

type NamedGraph = readonly [names: ReadonlyArray<string>, graph: string]

export interface PackedReplVariables {
  readonly saved: ReadonlyArray<NamedGraph>
  readonly unsaved: ReadonlyArray<string>
}

export interface PackedReplChanges {
  readonly saved: ReadonlyArray<NamedGraph>
  readonly removed: ReadonlyArray<string>
}

export interface ReplVariableStore {
  readonly save: () => PackedReplVariables | undefined
  readonly apply: (changes: PackedReplChanges) => ReadonlyArray<string>
}

const VARIABLE_STORE_PROGRAM = `
(() => {
  "use strict";
  const root = globalThis;
  const reserved = new Set(${JSON.stringify([...RESERVED_REPL_NAMES])});
  const { stringify, parse } = JSON;
  const { hasOwn, getPrototypeOf, keys, defineProperty, create, getOwnPropertyDescriptor: describe } = Object;
  const { isExtensible, isFrozen, isSealed, freeze, seal, preventExtensions } = Object;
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
      if (isExtensible(value)) return encode(value, false, false);
      if (isFrozen(value)) return [16, encode(value, true, true)];
      const sealed = isSealed(value);
      return [sealed ? 17 : 18, encode(value, false, sealed)];
    };
    const encode = (value, frozen, sealed) => {
      if (typeof value === "function") {
        if (!topLevel.has(value) || keys(value).length > 0) refuse();
        if (value.prototype && keys(value.prototype).length > 0) refuse();
        const base = getPrototypeOf(value);
        return topLevel.has(base)
          ? [4, value.name, Source.call(value), topLevel.get(value), put(base)]
          : [4, value.name, Source.call(value)];
      }
      const proto = getPrototypeOf(value);
      const array = proto === list && isArray(value);
      if (array || proto === plain || proto === null) {
        const kind = proto === null ? 8 : 7;
        const items = array ? [] : undefined;
        const node = array ? [6, items] : [kind];
        const names = ownKeys(value);
        let flags;
        let firstName = 0;
        if (array) {
          const length = describe(value, "length");
          for (let i = 0; i < length.value; i++) {
            const field = describe(value, i);
            if (field === undefined) {
              const key = names[firstName];
              const next = key === "length" ? length.value : +key;
              if (!(next > i && next <= length.value)) refuse();
              items.push(next === i + 1 ? [5] : [5, next - i]);
              i = next - 1;
              continue;
            }
            if (!field.enumerable || !hasOwn(field, "value")) refuse();
            if ((!field.writable && !frozen) || (!field.configurable && !sealed))
              (flags ??= []).push([i, field.writable, field.configurable]);
            items.push(put(field.value));
            firstName++;
          }
          if (names[firstName] !== "length") refuse();
          firstName++;
          if (!frozen && !length.writable) (flags ??= []).push(["length", false, false]);
        }
        for (let i = firstName; i < names.length; i++) {
          const key = names[i];
          if (typeof key !== "string") refuse();
          const field = describe(value, key);
          if (!field?.enumerable || !hasOwn(field, "value")) refuse();
          if ((!field.writable && !frozen) || (!field.configurable && !sealed))
            (flags ??= []).push([key, field.writable, field.configurable]);
          node.push(key, put(field.value));
        }
        return flags ? [19, node, flags] : node;
      }
      if (proto === Instant.prototype) return ownKeys(value).length ? refuse() : [9, getTime.call(value)];
      if (proto === Pattern.prototype) return keys(value).length ? refuse() : [10, value.source, value.flags, value.lastIndex];
      if (proto === SeenMap.prototype) {
        if (ownKeys(value).length) refuse();
        const node = [11];
        SeenMap.prototype.forEach.call(value, (item, key) => { node.push(put(key), put(item)); });
        return node;
      }
      if (proto === SeenSet.prototype) {
        if (ownKeys(value).length) refuse();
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
    const set = (target, key, value) =>
      defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
    const fill = (target, node, from) => {
      for (let i = from; i < node.length; i += 2) set(target, node[i], take(node[i + 1]));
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
          for (let i = 0; i < node[1].length; i++) {
            const item = node[1][i];
            if (isArray(item) && item[0] === 5) value.length += item.length === 2 ? item[1] : 1;
            else set(value, value.length, take(item));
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
        case 16: return freeze(take(node[1]));
        case 17: return seal(take(node[1]));
        case 18: return preventExtensions(take(node[1]));
        case 19: {
          const value = take(node[1]);
          for (const [key, writable, configurable] of node[2])
            defineProperty(value, key, { writable, configurable });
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

const readNames = (json: string): ReadonlyArray<string> => {
  const names = parseJsonText(json)
  return Array.isArray(names) ? names.filter((name) => typeof name === "string") : []
}

export const installReplVariableStore = (
  runtime: QuickJSRuntime,
  context: QuickJSContext
): ReplVariableStore => {
  const program = context.unwrapResult(context.evalCode(VARIABLE_STORE_PROGRAM, "variables.js"))
  const [names, forget, save, load, remove] = [
    context.getProp(program, "names"),
    context.getProp(program, "forget"),
    context.getProp(program, "save"),
    context.getProp(program, "load"),
    context.getProp(program, "remove")
  ]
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
    save: () => {
      const listed = bounded(() => call(names, []))
      if (listed === undefined) return undefined
      const nodes = new Map<string, string>()
      const unsaved = new Set<string>()
      const groups = new Map<string, ReadonlySet<string>>()
      try {
        for (const name of readNames(listed)) {
          const text = bounded(() => call(save, [name]))
          if (text === undefined) {
            unsaved.add(name)
            continue
          }
          const split = text.indexOf("\n")
          const owners = readNames(text.slice(0, split))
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
      const saved = [...new Set(groups.values())].map((group) => {
        const members = [...group].sort()
        const graph = members
          .map((name) => `[${JSON.stringify(name)},${nodes.get(name)}]`)
          .join(",")
        return [members, `[${graph}]`] as const
      })
      return { saved, unsaved: [...unsaved] }
    },
    apply: ({ removed, saved }) => {
      const failed = removed.filter((name) => call(remove, [name]) === undefined)
      for (const [group, graph] of saved) {
        const refused = bounded(() => call(load, [graph, JSON.stringify(group)]))
        const lost = refused === undefined ? group : readNames(refused)
        for (const name of lost) call(remove, [name])
        failed.push(...lost)
      }
      return failed
    }
  }
}
