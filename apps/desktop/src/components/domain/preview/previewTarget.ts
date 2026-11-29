import {
  type AppDestinationRef,
  APP_DESTINATION_REF_KIND,
  type SpaceTarget,
  type TaskTarget,
  spaceTargetAddress,
  taskTargetAddress
} from "@/lib/navigation/appDestination";

export type PreviewKind = "task" | "space" | "session" | "automation" | "memory" | "task_file";

export type PreviewTarget =
  | { readonly kind: "session"; readonly ref: string }
  | { readonly kind: "task"; readonly task: TaskTarget }
  | {
      readonly kind: "task_file";
      readonly task: TaskTarget;
      readonly attachmentId: number;
    }
  | { readonly kind: "space"; readonly space: SpaceTarget }
  | { readonly kind: "automation"; readonly ref: string }
  | { readonly kind: "memory"; readonly path: string };

export function previewTargetOf(ref: AppDestinationRef): PreviewTarget | undefined {
  switch (ref.kind) {
    case APP_DESTINATION_REF_KIND.session:
      return { kind: "session", ref: ref.session_ref };
    case APP_DESTINATION_REF_KIND.task:
      return { kind: "task", task: ref };
    case APP_DESTINATION_REF_KIND.taskFile:
      return { kind: "task_file", task: ref, attachmentId: ref.attachment_id };
    case APP_DESTINATION_REF_KIND.space:
      return { kind: "space", space: ref };
    case APP_DESTINATION_REF_KIND.automation:
      return ref.automation_ref == null
        ? undefined
        : { kind: "automation", ref: ref.automation_ref };
    case APP_DESTINATION_REF_KIND.memory:
      return ref.path == null ? undefined : { kind: "memory", path: ref.path };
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
      return `task:${taskTargetAddress(target.task)}`;
    case "task_file":
      return `task_file:${taskTargetAddress(target.task)}:${target.attachmentId}`;
    case "space":
      return `space:${spaceTargetAddress(target.space)}`;
    case "memory":
      return `memory:${target.path}`;
  }
}
