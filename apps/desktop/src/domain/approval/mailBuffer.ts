import type { MailCard, MailChange, MailContent } from "@arden-hq/protocol/sessions/mail";
import { isMailBuffer, isMailContent, mailAddressProblem } from "@arden-hq/protocol/sessions/mail";
import { sameJson } from "@arden-hq/std/json";
import { timerSlot } from "@/lib/dom/schedule";
import { createStore, type StoreApi } from "zustand/vanilla";
import { readStored, removeStored, writeStored } from "@/lib/data/storage";

type Action = Exclude<MailChange["action"], "edit">;
type Phase =
  | { readonly kind: "ready" | "writing" }
  | { readonly kind: "busy"; readonly action: Action }
  | { readonly kind: "error" | "conflict"; readonly message: string };

interface BufferState {
  readonly card: MailCard;
  readonly value: MailContent;
  readonly phase: Phase;
}
interface Port {
  readonly change: (input: MailChange) => Promise<MailCard>;
  readonly consent: (account: string) => Promise<void>;
  readonly updated: (card: MailCard) => void;
  readonly refresh: () => void;
  readonly conflict: (cause: unknown) => boolean;
}

const invalid: Phase = {
  kind: "error",
  message:
    "Check the field lengths. Use up to 998 characters for the subject and 200,000 for the message."
};
const ready: Phase = { kind: "ready" };
const conflict: Phase = {
  kind: "conflict",
  message:
    "This draft changed elsewhere. Your edits are still here. Copy them before opening the latest version."
};
const keyOf = (sessionId: string, ref: string) =>
  `arden.mail.edit.${JSON.stringify([sessionId, ref])}`;

interface EditorBuffer {
  readonly store: StoreApi<BufferState>;
  readonly receive: (card: MailCard) => void;
  readonly edit: (value: MailContent) => void;
  readonly commit: (action: Action) => Promise<void>;
  readonly flush: () => Promise<void>;
  readonly reload: (card: MailCard) => void;
  readonly connect: () => () => void;
}

type PendingEdit = () => Promise<boolean> | undefined;
const editors = new Map<PendingEdit, string>();

export function flushMailEdits(sessionId: string | null): Promise<boolean> | undefined {
  if (sessionId === null) return undefined;
  const pending: Promise<boolean>[] = [];
  for (const [save, session] of editors) {
    if (session !== sessionId) continue;
    const result = save();
    if (result) pending.push(result);
  }
  return pending.length ? Promise.all(pending).then((saved) => saved.every(Boolean)) : undefined;
}

const validation = (value: MailContent): Phase => (isMailContent(value) ? ready : invalid);

export const senderFor = ({ value, card }: Pick<BufferState, "card" | "value">): string =>
  value.account || (card.accounts.length === 1 ? (card.accounts[0] ?? "") : "");

export function mailBuffer(sessionId: string, initial: MailCard, port: Port): EditorBuffer {
  const key = keyOf(sessionId, initial.ref);
  const read = () => readStored(key, (value) => (isMailBuffer(value) ? value : undefined));
  const held = read();
  const restored = held !== undefined && !sameJson(held.content, initial.content);
  const value = restored ? held.content : initial.content;
  const store = createStore<BufferState>(() => ({
    card: initial,
    value,
    phase: restored && held.revision !== initial.revision ? conflict : validation(value)
  }));
  const timer = timerSlot();
  let writing: Promise<void> | undefined;
  let arriving: MailCard | undefined;
  let locked = false;
  const keep = (revision: number, content: MailContent) => writeStored(key, { revision, content });
  const clear = (revision: number, content: MailContent) => {
    const saved = read();
    if (saved?.revision === revision && sameJson(saved.content, content)) removeStored(key);
  };
  const dirty = () => {
    const { card, value } = store.getState();
    return !sameJson(card.content, value);
  };
  const receive = (next: MailCard) => {
    const { card, value, phase } = store.getState();
    if (next.ref !== initial.ref || next.revision < card.revision) return;
    if (locked || writing) {
      if (!arriving || arriving.revision <= next.revision) arriving = next;
      return;
    }
    if (next.revision === card.revision) {
      if (next !== card) store.setState({ card: next });
      return;
    }
    if ((dirty() || phase.kind === "conflict") && !sameJson(next.content, value)) {
      store.setState({ phase: conflict });
      return;
    }
    clear(card.revision, value);
    store.setState({ card: next, value: next.content, phase: ready });
  };
  const release = () => {
    const queued = arriving;
    arriving = undefined;
    if (queued) receive(queued);
  };
  const schedule = () => {
    timer.cancel();
    if (dirty() && !locked) timer.start(500, () => void flush());
  };
  const edit = (value: MailContent) => {
    const { card, phase, value: before } = store.getState();
    if (locked || phase.kind === "conflict" || card.state !== "draft") return;
    const kept = keep(card.revision, value);
    if (!writing && sameJson(value, card.content)) clear(card.revision, value);
    if (before === value) return;
    store.setState({
      value,
      phase: kept
        ? validation(value)
        : {
            kind: "error",
            message: "Copy your edits before closing. Arden couldn’t keep a local copy."
          }
    });
    schedule();
  };
  const flush = async () => {
    timer.cancel();
    if (writing) return writing;
    const { card, value, phase } = store.getState();
    if (
      locked ||
      !dirty() ||
      !isMailContent(value) ||
      phase.kind === "conflict" ||
      card.state !== "draft"
    )
      return;
    store.setState({ phase: { kind: "writing" } });
    writing = port
      .change({ ref: card.ref, revision: card.revision, action: "edit", content: value })
      .then((next) => {
        const current = store.getState().value;
        if (sameJson(current, next.content)) clear(card.revision, current);
        else keep(next.revision, current);
        store.setState({ card: next, phase: ready });
        port.updated(next);
      })
      .catch((cause: unknown) => {
        store.setState({
          phase: port.conflict(cause)
            ? conflict
            : { kind: "error", message: "Arden couldn’t save your edits. Your text is still here." }
        });
        port.refresh();
      })
      .finally(() => {
        writing = undefined;
        release();
        if (store.getState().phase.kind === "ready" && dirty()) schedule();
      });
    return writing;
  };
  const commit = async (action: Action) => {
    if (locked) return;
    const selected = store.getState();
    const account = senderFor(selected);
    locked = true;
    timer.cancel();
    try {
      if (writing) await writing;
      const { card, value, phase } = store.getState();
      if (
        phase.kind === "conflict" ||
        (card.state !== "draft" && !(action === "discard" && card.state === "uncertain"))
      )
        return;
      if (
        action !== "discard" &&
        (!isMailContent(value) ||
          mailAddressProblem(value, card.kind) ||
          !value.to.trim() ||
          !value.body.trim())
      )
        return;
      if (
        action !== "discard" &&
        (account !== senderFor({ value, card }) || !sameJson(selected.value, value))
      ) {
        store.setState({ phase: conflict });
        return;
      }
      if (
        action !== "discard" &&
        (!card.actions.includes(action) || !card.accounts.includes(account))
      )
        return;
      store.setState({ phase: { kind: "busy", action } });
      if (action === "save") {
        try {
          await port.consent(account);
        } catch {
          store.setState({
            phase: {
              kind: "error",
              message: "Gmail access wasn’t granted. The draft is still here."
            }
          });
          return;
        }
      }
      if (
        arriving &&
        (arriving.revision > card.revision ||
          (action !== "discard" &&
            (!arriving.actions.includes(action) || !arriving.accounts.includes(account))))
      ) {
        store.setState({ phase: conflict });
        return;
      }
      const next = await port.change({
        ref: card.ref,
        revision: card.revision,
        action,
        content: action === "discard" ? card.content : { ...value, account }
      });
      clear(card.revision, value);
      store.setState({ card: next, value: next.content, phase: ready });
      port.updated(next);
    } catch (cause) {
      store.setState({
        phase: port.conflict(cause)
          ? conflict
          : {
              kind: "error",
              message: "Arden couldn’t confirm the result. Check the draft before trying again."
            }
      });
      port.refresh();
    } finally {
      locked = false;
      release();
    }
  };
  const reload = (next: MailCard) => {
    if (locked || writing || next.ref !== initial.ref) return;
    if (next.revision < store.getState().card.revision) return;
    const held = read();
    if (held && sameJson(held.content, store.getState().value)) removeStored(key);
    store.setState({ card: next, value: next.content, phase: ready });
    port.refresh();
  };
  const settle = async () => {
    while (writing || timer.pending()) await flush();
    return !dirty() && !locked && store.getState().phase.kind !== "conflict";
  };
  const connect = () => {
    const pending = () =>
      writing || timer.pending() || dirty() || store.getState().phase.kind === "conflict"
        ? settle()
        : undefined;
    editors.set(pending, sessionId);
    schedule();
    return () => {
      if (writing || timer.pending()) void settle().finally(() => editors.delete(pending));
      else editors.delete(pending);
    };
  };
  return { store, receive, edit, commit, flush, reload, connect };
}
