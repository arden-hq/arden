import { describe, expect, mock, test } from "bun:test";
import { taskTargetOf } from "@arden-hq/protocol/destinations";
import { appDestinationHref, parseAppDestinationHref } from "@/lib/navigation/appDestination";

const SPACE_UUID = "0b1f4a52-7c1e-4d3a-9a64-2f6d8e1c5b70";
const TASK_ID = "work:0b1f4a52-7c1e-4d3a-9a64-2f6d8e1c5b70";

const fetches: string[] = [];
const space = Object.assign(Object.create(null), {
  space_id: "space-1",
  space_ref: "calm-otter~a1b2c3",
  name: "Home"
});
const task = Object.assign(Object.create(null), {
  item_id: "work:fetched",
  task_ref: "ship-it~d4e5f6"
});

const actual = await import("@/api/spaces");

void mock.module("@/api/spaces", () => ({
  ...actual,
  fetchSpaceByRef: async (ref: string) => {
    fetches.push(`space:${ref}`);
    return ref === space.space_ref ? space : undefined;
  },
  fetchTaskByRef: async (ref: string) => {
    fetches.push(`task:${ref}`);
    return ref === task.task_ref ? task : undefined;
  },
  fetchWorkPage: async () => ({ page: { items: [] } })
}));

const { getState, setState } = await import("@/stores");
const { useTaskStore } = await import("@/stores/tasks");
const { refNeedsLookup, resolveAppDestinationRefIn } = await import(
  "@/actions/appDestinationRef"
);
const { loadedTaskOf, spaceOf, taskOf } = await import("@/actions/linkRecords");

test("a ref link reads as a ref", () => {
  expect(parseAppDestinationHref("arden:space/calm-otter~a1b2c3")).toEqual({
    kind: "space",
    space_ref: "calm-otter~a1b2c3"
  });
  expect(parseAppDestinationHref("arden:task/ship-it~d4e5f6")).toEqual({
    kind: "task",
    task_ref: "ship-it~d4e5f6"
  });
  expect(parseAppDestinationHref("arden:task/ship-it~d4e5f6/file/3")).toEqual({
    kind: "task_file",
    task_ref: "ship-it~d4e5f6",
    attachment_id: 3
  });
});

test("legacy ids stored in old text still read as ids", () => {
  expect(parseAppDestinationHref(`arden:space/${SPACE_UUID}`)).toEqual({
    kind: "space",
    space_id: SPACE_UUID
  });
  expect(parseAppDestinationHref(`arden:task/${encodeURIComponent(TASK_ID)}`)).toEqual({
    kind: "task",
    item_id: TASK_ID
  });
  expect(parseAppDestinationHref(`arden:work/${encodeURIComponent(TASK_ID)}`)).toEqual({
    kind: "task",
    item_id: TASK_ID
  });
  expect(parseAppDestinationHref(`arden:task/${encodeURIComponent(TASK_ID)}/file/2`)).toEqual({
    kind: "task_file",
    item_id: TASK_ID,
    attachment_id: 2
  });
  expect(taskTargetOf("ship-it~d4e5f6")).toEqual({ task_ref: "ship-it~d4e5f6" });
});

test("links built from refs round-trip", () => {
  for (const href of [
    "arden:space/calm-otter~a1b2c3",
    "arden:task/ship-it~d4e5f6",
    "arden:task/ship-it~d4e5f6/file/3"
  ]) {
    const parsed = parseAppDestinationHref(href);
    expect(parsed && appDestinationHref(parsed)).toBe(href);
  }
});

test("a loaded Space resolves by ref without a request", () => {
  fetches.length = 0;
  setState({ spaces: { ...getState().spaces, recordsById: { [space.space_id]: space } } });
  expect(
    resolveAppDestinationRefIn(getState(), { kind: "space", space_ref: space.space_ref }, undefined)
  ).toEqual({ kind: "space", space_id: space.space_id });
  expect(resolveAppDestinationRefIn(getState(), { kind: "space", space_id: space.space_id }, undefined)).toEqual(
    { kind: "space", space_id: space.space_id }
  );
  expect(fetches).toEqual([]);
});

test("an unloaded Space ref asks the by-ref route and is kept", async () => {
  fetches.length = 0;
  setState({ spaces: { ...getState().spaces, recordsById: {} } });
  const reference = { kind: "space", space_ref: space.space_ref } as const;
  expect(refNeedsLookup(reference)).toBe(true);
  expect(resolveAppDestinationRefIn(getState(), reference, undefined)).toBeUndefined();
  expect(await spaceOf(reference)).toBe(space);
  expect(fetches).toEqual([`space:${space.space_ref}`]);
  expect(resolveAppDestinationRefIn(getState(), reference, undefined)).toEqual({
    kind: "space",
    space_id: space.space_id
  });
  expect(await spaceOf({ space_ref: "gone~000000" })).toBeUndefined();
});

test("a Task ref resolves from loaded Tasks, else by the by-ref route", async () => {
  fetches.length = 0;
  useTaskStore.setState({ tasks: new Map() });
  const reference = { kind: "task_file", task_ref: task.task_ref, attachment_id: 4 } as const;
  expect(refNeedsLookup(reference)).toBe(true);
  expect(resolveAppDestinationRefIn(getState(), reference, loadedTaskOf(reference))).toBeUndefined();
  expect(await taskOf(reference)).toBe(task);
  useTaskStore.setState({ tasks: new Map([[task.item_id, task]]) });
  expect(resolveAppDestinationRefIn(getState(), reference, loadedTaskOf(reference))).toEqual({
    kind: "task",
    item_id: task.item_id,
    file: 4
  });
  expect(fetches).toEqual([`task:${task.task_ref}`]);
  expect(await taskOf({ task_ref: "gone~000000" })).toBeUndefined();
});

test("a legacy Task id needs no lookup", () => {
  const reference = { kind: "task", item_id: TASK_ID } as const;
  expect(refNeedsLookup(reference)).toBe(false);
  expect(resolveAppDestinationRefIn(getState(), reference, loadedTaskOf(reference))).toEqual({
    kind: "task",
    item_id: TASK_ID
  });
});

const { withRef } = await import("@/actions/linkRecords");

describe("withRef", () => {
  test("swaps a Task id for its loaded ref and keeps the file", () => {
    expect(withRef({ kind: "task_file", item_id: "work:a:b", attachment_id: 3 }, "report~abc123")).toEqual(
      { kind: "task_file", task_ref: "report~abc123", attachment_id: 3 }
    );
  });

  test("keeps the id link when no ref is loaded", () => {
    const destination = { kind: "space", space_id: "uuid" } as const;
    expect(withRef(destination, undefined)).toBe(destination);
  });
});

test("a Space ref resolves against the state it is given", () => {
  setState({ spaces: { ...getState().spaces, recordsById: {} } });
  const held = { ...getState(), spaces: { ...getState().spaces, recordsById: { [space.space_id]: space } } };
  expect(
    resolveAppDestinationRefIn(held, { kind: "space", space_ref: space.space_ref }, undefined)
  ).toEqual({ kind: "space", space_id: space.space_id });
  expect(
    resolveAppDestinationRefIn(getState(), { kind: "space", space_ref: space.space_ref }, undefined)
  ).toBeUndefined();
});

test("asking for the same Task ref twice reads it once", async () => {
  fetches.length = 0;
  useTaskStore.setState({ tasks: new Map() });
  const { taskItemIdOf } = await import("@/actions/linkRecords");
  const ref = { task_ref: task.task_ref };
  const [first, second] = await Promise.all([taskOf(ref), taskOf(ref)]);
  expect(first).toBe(task);
  expect(second).toBe(task);
  expect(await taskItemIdOf(ref)).toBe(task.item_id);
  expect(fetches).toEqual([`task:${task.task_ref}`]);
});

test("a slow ref navigation aborts instead of overwriting a newer navigation", async () => {
  const { navigateToAppDestinationRef } = await import("@/actions/navigation");
  const { beginNavigation } = await import("@/lib/navigation/navigationIntent");
  const saved = getState();
  const savedTasks = useTaskStore.getState();
  try {
    useTaskStore.setState({ tasks: new Map(), peekId: null });
    const pending = navigateToAppDestinationRef({
      kind: "task",
      task_ref: task.task_ref
    });
    beginNavigation();
    const result = await pending;
    expect(result).toEqual({ ok: false, error: "", reason: "cancelled" });
    expect(useTaskStore.getState().peekId).toBeNull();
  } finally {
    useTaskStore.setState(savedTasks, true);
    setState(saved, true);
  }
});
