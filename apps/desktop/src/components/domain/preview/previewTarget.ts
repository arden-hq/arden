import type { AppDestinationRef } from "@/lib/navigation/appDestination";

export type PreviewTarget =
  | { readonly kind: "session"; readonly ref: string }
  | { readonly kind: "task"; readonly id: string }
  | { readonly kind: "task_file"; readonly itemId: string; readonly attachmentId: number }
  | { readonly kind: "space"; readonly key: string }
  | { readonly kind: "automation"; readonly ref: string }
  | { readonly kind: "memory"; readonly path: string };

export type PreviewKind = PreviewTarget["kind"];

export function previewTargetOf(ref: AppDestinationRef): PreviewTarget | undefined {
  switch (ref.kind) {
    case "session":
      return { kind: "session", ref: ref.session_ref };
    case "task":
      return { kind: "task", id: ref.item_id };
    case "task_file":
      return { kind: "task_file", itemId: ref.item_id, attachmentId: ref.attachment_id };
    case "space":
      return { kind: "space", key: ref.space_id };
    case "automation":
      return ref.automation_ref === undefined
        ? undefined
        : { kind: "automation", ref: ref.automation_ref };
    case "memory":
      return ref.path === undefined ? undefined : { kind: "memory", path: ref.path };
    case "home":
    case "settings":
      return undefined;
  }
}

export function opensBeforeRead(kind: PreviewKind): boolean {
  return kind !== "task_file";
}

export function previewKey(target: PreviewTarget): string {
  switch (target.kind) {
    case "session":
    case "automation":
      return `${target.kind}:${target.ref}`;
    case "task":
      return `task:${target.id}`;
    case "task_file":
      return `task_file:${target.attachmentId}`;
    case "space":
      return `space:${target.key}`;
    case "memory":
      return `memory:${target.path}`;
  }
}
