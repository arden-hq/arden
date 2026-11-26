import { nameText, spaceIdOf } from "@arden-hq/protocol/sessions";
import { TASK_BODY, TASK_SPACE } from "@arden-hq/protocol/spaces/work";
import { summaryTextOf } from "@/api/sessions";
import {
  DESCRIPTION_KIND,
  LAST_RESULT_KIND,
  LAST_RUN_KIND
} from "@/domain/automation/automationKinds";
import { chatSpaceName } from "@/domain/chat/chatPlace";
import { markdownWords } from "@arden-hq/protocol/chat";
import { workRoutes } from "@arden-hq/protocol/spaces/work";
import { cutText } from "@arden-hq/std/text";
import { fetchBinary, isApiStatus } from "@/api/core";
import { fetchWorkPage } from "@/api/spaces";
import { fetchSpaceDetail } from "@/actions/spaces/records";
import { cachedMemoryPageVersion, readMemoryArtifactDetail } from "@/api/memoryArtifacts";
import type { SessionListItem } from "@/api/types";
import { resolveSessionRef } from "@/actions/session-roster";
import { isAgentSession } from "@/domain/chat/sessionPresentation";
import { automationScheduleLabel } from "@/domain/automation/automationLabels";
import { attachmentTextFormat } from "@/domain/work/attachmentFormat";
import { STATE_LABEL, stateOf } from "@/domain/work/workState";
import { formatBytes } from "@arden-hq/std/count";
import { formatRelativePastAgo } from "@/lib/format/format";
import { getState } from "@/stores";
import { automationsRemote } from "@/stores/server-lists";
import { sessionById, sessionByRef } from "@/stores/session-sets";
import { useTaskStore } from "@/stores/tasks";
import { previewKey, type PreviewTarget } from "./previewTarget";
import { PREVIEW_KIND } from "@/components/domain/preview/previewTarget";
import { SPACE_TASK_STATUS } from "@/lib/protocolValues/spaces";

export const PREVIEW_DATA_KIND = { object: "object", agent: "agent" } as const;

export type PreviewData =
  | { readonly kind: typeof PREVIEW_DATA_KIND.agent; readonly session: SessionListItem }
  | {
      readonly kind: typeof PREVIEW_DATA_KIND.object;
      readonly title: string;
      readonly meta: string | undefined;
      readonly body: string | undefined;
      readonly space?: { readonly key: string; readonly title: string } | undefined;
      readonly where: string | undefined;
      readonly source?: string | undefined;
    };

export class PreviewMissing extends Error {}

export type PreviewResult = PreviewData | undefined;

const TTL_MS = 60_000;
const BODY_CHARS = 280;
const FILE_HEAD_BYTES = 2_000;
const FILE_READ_MAX_BYTES = 64_000;
const lastActiveDay = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

interface CacheEntry {
  readonly at: number;
  readonly promise: Promise<PreviewResult>;
  settled?: { readonly result: PreviewResult };
  version?: string | undefined;
}
const cache = new Map<string, CacheEntry>();

const titleKey = (text: string) => markdownWords(text).toLowerCase();

function withoutTitleLine(markdown: string, title: string | undefined): string {
  if (title === undefined) return markdown;
  const wanted = titleKey(title);
  if (wanted === "") return markdown;
  const lines = markdown.split("\n");
  const first = lines.findIndex((line) => line.trim() !== "");
  if (first < 0 || titleKey(lines[first] ?? "") !== wanted) return markdown;
  return lines.slice(first + 1).join("\n");
}

function plain(
  markdown: string | null | undefined,
  title?: string,
  max = BODY_CHARS
): string | undefined {
  if (!markdown) return undefined;
  const text = markdownWords(withoutTitleLine(markdown, title));
  return text === "" ? undefined : cutText(text, max);
}

function spaceOf(
  key: string | null | undefined,
  chatTitle?: string | null
): { key: string; title: string } | undefined {
  if (!key) return undefined;
  const space = getState().spaces.overview?.spaces.find((entry) => entry.key === key);
  if (space === undefined) return undefined;
  const title = chatTitle === undefined ? space.title : chatSpaceName(chatTitle, space.title);
  return title === null ? undefined : { key, title };
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function missingOn404(error: unknown): never {
  throw isApiStatus(error, 404) ? new PreviewMissing() : error;
}

async function read(target: PreviewTarget): Promise<PreviewResult> {
  switch (target.kind) {
    case PREVIEW_KIND.session: {
      const { sessions } = getState();
      const known = sessionByRef(sessions, target.ref) ?? sessionById(sessions, target.ref);
      const session =
        known !== undefined && summaryTextOf(known) !== undefined && !isAgentSession(known)
          ? known
          : await resolveSessionRef(target.ref);
      if (session === null) throw new PreviewMissing();
      if (isAgentSession(session)) return { kind: PREVIEW_DATA_KIND.agent, session };
      const day = lastActiveDay.format(new Date(session.last_activity));
      return {
        kind: PREVIEW_DATA_KIND.object,
        title: nameText(session.name)?.trim() || "Untitled chat",
        meta: undefined,
        body: plain(summaryTextOf(session), nameText(session.name)?.trim()),
        space: spaceOf(spaceIdOf(session.space), nameText(session.name)),
        where: day
      };
    }
    case PREVIEW_KIND.task: {
      const task =
        useTaskStore.getState().tasks.get(target.id) ??
        (await fetchWorkPage({ limit: 1, targetItemId: target.id })).page.items.find(
          (item) => item.item_id === target.id
        );
      if (task === undefined) throw new PreviewMissing();
      return {
        kind: PREVIEW_DATA_KIND.object,
        title: task.text,
        meta: `${STATE_LABEL[stateOf(task)]}, ${formatRelativePastAgo(task.updated_at)}`,
        body: plain(task.body.kind === TASK_BODY.detailed ? task.body.text : undefined, task.text),
        space: spaceOf(task.space.kind === TASK_SPACE.space ? task.space.space_id : null),
        where: undefined
      };
    }
    case PREVIEW_KIND.taskFile: {
      const { page } = await fetchWorkPage({ limit: 1, targetItemId: target.itemId });
      const file = page.attachments.find((entry) => entry.attachment_id === target.attachmentId);
      if (file === undefined) throw new PreviewMissing();
      if (attachmentTextFormat(file) === undefined) return undefined;
      const head =
        file.size > FILE_READ_MAX_BYTES
          ? undefined
          : await (
              await fetchBinary(workRoutes.attachment(file.attachment_id))
            )
              .slice(0, FILE_HEAD_BYTES)
              .text();
      const task = page.items.find((item) => item.item_id === target.itemId);
      return {
        kind: PREVIEW_DATA_KIND.object,
        title: file.name,
        meta: `${formatBytes(file.size)}, saved ${formatRelativePastAgo(file.created_at)}`,
        body: plain(head, file.name),
        where: task?.text
      };
    }
    case PREVIEW_KIND.space: {
      const held = () => getState().spaces.detailByKey[target.key];
      if (held() === undefined) await fetchSpaceDetail(target.key);
      const detail = held();
      if (detail === undefined) throw new Error("The Space did not load.");
      const open = detail.work.work_items.filter(
        (task) => task.status === SPACE_TASK_STATUS.open
      ).length;
      return {
        kind: PREVIEW_DATA_KIND.object,
        title: detail.title,
        meta: undefined,
        body: undefined,
        where: `${count(open, "open Task", "open Tasks")}, ${count(detail.sessions.length, "chat", "chats")}`
      };
    }
    case PREVIEW_KIND.automation: {
      if (automationsRemote.get() === null) await automationsRemote.read();
      const automation = automationsRemote
        .get()
        ?.find((candidate) => candidate.automation_ref === target.ref);
      if (automation === undefined) throw new PreviewMissing();
      return {
        kind: PREVIEW_DATA_KIND.object,
        title: automation.name,
        meta: automation.enabled ? automationScheduleLabel(automation) : "Paused",
        body:
          plain(
            automation.last_result.kind === LAST_RESULT_KIND.text
              ? automation.last_result.text
              : undefined,
            automation.name
          ) ??
          plain(
            automation.description.kind === DESCRIPTION_KIND.none
              ? undefined
              : automation.description.text,
            automation.name
          ),
        where:
          automation.last_run.kind === LAST_RUN_KIND.ran
            ? `Last ran ${formatRelativePastAgo(automation.last_run.at)}`
            : undefined
      };
    }
    case PREVIEW_KIND.memory: {
      const { artifact } = await readMemoryArtifactDetail(target.path).catch(missingOn404);
      return {
        kind: PREVIEW_DATA_KIND.object,
        title: artifact.title,
        meta: artifact.updatedAt
          ? `Edited ${formatRelativePastAgo(artifact.updatedAt)}`
          : undefined,
        body: plain(artifact.content, artifact.title, 360),
        where: target.path,
        source: artifact.content ?? undefined
      };
    }
  }
}

export function loadPreview(target: PreviewTarget): Promise<PreviewResult> {
  const key = previewKey(target);
  const hit = fresh(target);
  if (hit) return hit.promise;
  const now = Date.now();
  for (const [stale, entry] of cache) if (now - entry.at >= TTL_MS) cache.delete(stale);
  const entry: CacheEntry = { at: now, promise: read(target) };
  cache.set(key, entry);
  entry.promise.then(
    (result) => {
      if (result?.kind === PREVIEW_DATA_KIND.agent) cache.delete(key);
      else {
        entry.settled = { result };
        if (target.kind === PREVIEW_KIND.memory) entry.version = memoryStamp(target.path);
      }
    },
    () => cache.delete(key)
  );
  return entry.promise;
}

export function cachedPreview(
  target: PreviewTarget
): { readonly result: PreviewResult } | undefined {
  return fresh(target)?.settled;
}

function fresh(target: PreviewTarget): CacheEntry | undefined {
  const hit = cache.get(previewKey(target));
  if (hit === undefined || Date.now() - hit.at >= TTL_MS) return undefined;
  if (
    target.kind === PREVIEW_KIND.memory &&
    hit.settled &&
    (hit.version === undefined || hit.version !== memoryStamp(target.path))
  )
    return undefined;
  return hit;
}

function memoryStamp(path: string): string | undefined {
  const version = cachedMemoryPageVersion(path);
  return version === undefined ? undefined : `${getState().memoryVaultVersion}:${version}`;
}
