import { type AppDestinationRef, APP_DESTINATION_REF_KIND } from "@/lib/navigation/appDestination";

export type PreviewKind = "task" | "space" | "session" | "automation" | "memory" | "task_file";

export type PreviewTarget =
  | { readonly kind: "session"; readonly ref: string }
  | { readonly kind: "task"; readonly id: string }
  | {
      readonly kind: "task_file";
      readonly itemId: string;
      readonly attachmentId: number;
    }
  | { readonly kind: "space"; readonly key: string }
  | { readonly kind: "automation"; readonly ref: string }
  | { readonly kind: "memory"; readonly path: string };

export function previewTargetOf(ref: AppDestinationRef): PreviewTarget | undefined {
  switch (ref.kind) {
    case APP_DESTINATION_REF_KIND.session:
      return { kind: "session", ref: ref.session_ref };
    case APP_DESTINATION_REF_KIND.task:
      return { kind: "task", id: ref.item_id };
    case APP_DESTINATION_REF_KIND.taskFile:
      return { kind: "task_file", itemId: ref.item_id, attachmentId: ref.attachment_id };
    case APP_DESTINATION_REF_KIND.space:
      return { kind: "space", key: ref.space_id };
    case APP_DESTINATION_REF_KIND.automation:
      return ref.automation_ref === undefined
        ? undefined
        : { kind: "automation", ref: ref.automation_ref };
    case APP_DESTINATION_REF_KIND.memory:
      return ref.path === undefined ? undefined : { kind: "memory", path: ref.path };
    case APP_DESTINATION_REF_KIND.home:
    case APP_DESTINATION_REF_KIND.settings:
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
