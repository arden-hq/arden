import { type AppDestinationRef, APP_DESTINATION_REF_KIND } from "@/lib/navigation/appDestination";

export const PREVIEW_KIND = {
  task: "task",
  space: "space",
  session: "session",
  automation: "automation",
  memory: "memory",
  taskFile: "task_file"
} as const;
export type PreviewKind = (typeof PREVIEW_KIND)[keyof typeof PREVIEW_KIND];

export type PreviewTarget =
  | { readonly kind: typeof PREVIEW_KIND.session; readonly ref: string }
  | { readonly kind: typeof PREVIEW_KIND.task; readonly id: string }
  | {
      readonly kind: typeof PREVIEW_KIND.taskFile;
      readonly itemId: string;
      readonly attachmentId: number;
    }
  | { readonly kind: typeof PREVIEW_KIND.space; readonly key: string }
  | { readonly kind: typeof PREVIEW_KIND.automation; readonly ref: string }
  | { readonly kind: typeof PREVIEW_KIND.memory; readonly path: string };

export function previewTargetOf(ref: AppDestinationRef): PreviewTarget | undefined {
  switch (ref.kind) {
    case APP_DESTINATION_REF_KIND.session:
      return { kind: PREVIEW_KIND.session, ref: ref.session_ref };
    case APP_DESTINATION_REF_KIND.task:
      return { kind: PREVIEW_KIND.task, id: ref.item_id };
    case APP_DESTINATION_REF_KIND.taskFile:
      return { kind: PREVIEW_KIND.taskFile, itemId: ref.item_id, attachmentId: ref.attachment_id };
    case APP_DESTINATION_REF_KIND.space:
      return { kind: PREVIEW_KIND.space, key: ref.space_id };
    case APP_DESTINATION_REF_KIND.automation:
      return ref.automation_ref === undefined
        ? undefined
        : { kind: PREVIEW_KIND.automation, ref: ref.automation_ref };
    case APP_DESTINATION_REF_KIND.memory:
      return ref.path === undefined ? undefined : { kind: PREVIEW_KIND.memory, path: ref.path };
    case APP_DESTINATION_REF_KIND.home:
    case APP_DESTINATION_REF_KIND.settings:
      return undefined;
  }
}

export function opensBeforeRead(kind: PreviewKind): boolean {
  return kind !== PREVIEW_KIND.taskFile;
}

export function previewKey(target: PreviewTarget): string {
  switch (target.kind) {
    case PREVIEW_KIND.session:
    case PREVIEW_KIND.automation:
      return `${target.kind}:${target.ref}`;
    case PREVIEW_KIND.task:
      return `task:${target.id}`;
    case PREVIEW_KIND.taskFile:
      return `task_file:${target.attachmentId}`;
    case PREVIEW_KIND.space:
      return `space:${target.key}`;
    case PREVIEW_KIND.memory:
      return `memory:${target.path}`;
  }
}
