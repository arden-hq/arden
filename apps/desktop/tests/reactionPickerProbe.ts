import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost" });
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
Reflect.deleteProperty(Element.prototype, "animate");
const app = document.createElement("div");
app.id = "app";
document.body.append(app);

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { PAGE_BOUNDS, REACTION_ACTOR } = await import("@arden-hq/protocol/chat");
const { ReactionPicker } = await import("@/components/ui/ReactionPicker");
const { MessageReactions } = await import("@/features/chat/components/MessageReactions");
const { getState } = await import("@/stores");
const { assistantRow } = await import("@/stores/ui-message");
const { SESSION_TYPE } = await import("@arden-hq/protocol/sessions");
const { listedSession } = await import("./chatEventFixtures");

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

async function mount(element: ReturnType<typeof createElement>) {
  const host = document.createElement("div");
  app.append(host);
  const root = createRoot(host);
  await act(async () => root.render(element));
  await settle();
  return {
    host,
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    }
  };
}

async function click(element: Element | null | undefined) {
  if (!(element instanceof HTMLElement)) throw new Error("nothing to click");
  await act(async () => element.click());
  await settle();
}

async function type(text: string) {
  const input = document.querySelector<HTMLInputElement>('[role="dialog"] input');
  if (input === null) throw new Error("no search field");
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setValue?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  return input;
}

const dialog = () => document.querySelector('[role="dialog"][aria-label="React"]');
const choices = () =>
  Array.from(dialog()?.querySelectorAll<HTMLButtonElement>(".reaction-choice:not([data-more])") ?? []).map(
    (button) => button.textContent
  );
const pressed = () =>
  Array.from(dialog()?.querySelectorAll('[aria-pressed="true"]') ?? []).map((button) => [
    button.textContent,
    button.getAttribute("aria-label")
  ]);

const result: Record<string, unknown> = {};

getState().setSessions([listedSession("chat-a", SESSION_TYPE.chat)]);
getState().setCurrentSession("chat-a");
getState().setHistory(
  [
    assistantRow({
      id: "a1",
      sourceMessageId: "a1",
      turnId: "turn",
      content: "Done.",
      reactions: [{ actor: REACTION_ACTOR.user, emoji: "👍", updated_at: "2026-12-12T10:00:00Z" }]
    })
  ],
  { has_more_before: false, has_more_after: false, bounds: { kind: PAGE_BOUNDS.empty } }
);
const pill = await mount(createElement(MessageReactions, { id: "a1" }));
const pillButton = pill.host.querySelector("button.reaction-pill");
result.pillLabel = pillButton?.getAttribute("aria-label");
result.closedBefore = dialog() === null;
await click(pillButton);
result.pillExpanded = pillButton?.getAttribute("aria-expanded");
result.pillPicker = { choices: choices(), pressed: pressed() };
await pill.unmount();

const picked: string[] = [];
let closed = 0;
const picker = await mount(
  createElement(ReactionPicker, {
    open: true,
    anchor: { current: app },
    selected: "🦩",
    onPick: (emoji: string) => picked.push(emoji),
    onClose: () => (closed += 1)
  })
);
result.bar = { choices: choices(), pressed: pressed() };
await click(dialog()?.querySelector('[aria-label="More emoji"]'));
const field = document.querySelector<HTMLInputElement>('[role="dialog"] input');
result.search = {
  placeholder: field?.getAttribute("placeholder"),
  focused: document.activeElement === field,
  sections: Array.from(dialog()?.querySelectorAll(".reaction-grid__title") ?? []).map(
    (title) => title.textContent
  )
};
await type("fire");
result.fire = choices();
await click(
  Array.from(dialog()?.querySelectorAll(".reaction-choice") ?? []).find(
    (button) => button.textContent === "🔥"
  )
);
result.afterPick = { picked: [...picked], closed };
await picker.unmount();

const again = await mount(
  createElement(ReactionPicker, {
    open: true,
    anchor: { current: app },
    selected: undefined,
    onPick: (emoji: string) => picked.push(emoji),
    onClose: () => {}
  })
);
await click(dialog()?.querySelector('[aria-label="More emoji"]'));
const pasted = await type("🦩");
result.pasted = choices();
await act(async () => {
  pasted.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
});
await settle();
result.enter = picked.at(-1);
await again.unmount();

const empty = await mount(
  createElement(ReactionPicker, {
    open: true,
    anchor: { current: app },
    selected: undefined,
    onPick: () => {},
    onClose: () => {}
  })
);
await click(dialog()?.querySelector('[aria-label="More emoji"]'));
await type("qqqzz");
result.empty = dialog()?.querySelector(".reaction-grid__empty")?.textContent;
await empty.unmount();

process.stdout.write(JSON.stringify(result));
await GlobalRegistrator.unregister();
