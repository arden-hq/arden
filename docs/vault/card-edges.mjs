// Measures the start and end edges of every approval card that holds a boxed field, in the real
// layout, light and dark (the Vault rig: `.local/demos/vault`, served by `vite preview` on :5411).
// The rule (owner, 2026-11-17): text has one inset on both sides, the card's content inset: the
// title, the sentences, a field's typed text and its error line start on it. A boxed field hangs
// out by its text inset on both sides, so its box is as far from the card's left edge as from its
// right. The buttons end on the same edge as the card's boxes: on the field's box edge in a card
// with a field, on the text edge in a card without one; and the last button is as far from the
// card's bottom edge as from its end edge.
//
//   node docs/vault/card-edges.mjs [out.json]
//
// Exits 1 when a card breaks the rule (more than 0.5px apart). Each row names the card, the
// theme and the measured x positions in CSS pixels.
import { writeFileSync } from "node:fs";
import { chromium } from "/Users/escept1co/src/ntrp/tasks/tools/css-rig/node_modules/playwright-core/index.mjs";

const SHELL = `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const CARDS = [
  { name: "password card", params: { card: "1" }, fail: "Save password" },
  { name: "use a key", params: { card: "use" } },
  { name: "use a local key", params: { card: "use", local: "1" } },
  { name: "add a key", params: { card: "ask" }, fail: "Save key" },
  { name: "add a local key", params: { card: "ask", local: "1" } },
  { name: "automation", params: { card: "automation" }, open: "Instructions" },
  // In the ask dock, whose pager sits on the buttons' line.
  { name: "use a key, docked", params: { card: "use", dock: "1" } },
  { name: "add a key, docked", params: { card: "ask", dock: "1" } },
  { name: "automation, docked", params: { card: "automation", dock: "1" }, open: "Instructions" },
  // Step 4: paying with a saved card, and a payment frame Arden does not know. "refuse" sets the
  // rig's answer and presses the button, so the card shows its refusal line.
  { name: "pay with a card", params: { card: "pay" } },
  { name: "pay, Touch ID cancelled", params: { card: "pay" }, refuse: { __pay: "cancelled", button: "Pay with Touch ID" } },
  { name: "pay, no Touch ID", params: { card: "pay", touchid: "0" } },
  { name: "unknown payment frame", params: { card: "frame" } },
  { name: "payment frame, refused", params: { card: "frame" }, refuse: { __frame: "no_approval", button: "Allow once" } },
  { name: "pay with a card, docked", params: { card: "pay", dock: "1" } }
];

const measure = () => {
  const card = document.querySelector("#card .board-approval-card");
  const root = card.querySelector(".approval-card, .approval-frame, .site-secret-card") ?? card;
  const textStart = (element) => {
    if (!element) return null;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => (node.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)
    });
    const node = walker.nextNode();
    if (!node) return null;
    const range = document.createRange();
    const offset = node.textContent.search(/\S/);
    range.setStart(node, offset);
    range.setEnd(node, offset + 1);
    return range.getBoundingClientRect().left;
  };
  const inputStart = (input) => {
    if (!input) return null;
    const style = getComputedStyle(input);
    return input.getBoundingClientRect().left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth);
  };
  const fields = [...root.querySelectorAll("input:not([type=hidden]), textarea")].filter(
    (input) => input.getClientRects().length > 0
  );
  // An editable title is an inline edit: its box hangs by its own inset and is checked for
  // symmetry, while the buttons line up with the card's boxed fields.
  const inlineTitle = (input) => input.closest(".approval-edit__name") !== null;
  const allBoxes = fields.map((input) => input.closest(".arden-field-shell") ?? input);
  const boxes = allBoxes.filter((_box, index) => !inlineTitle(fields[index]));
  const buttons = [...root.querySelectorAll("[data-card-actions] button")].filter(
    (button) => button.getClientRects().length > 0
  );
  // The card's content edge: its width less the content inset the card publishes.
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;visibility:hidden;width:var(--approval-content-inset)";
  root.append(probe);
  const inset = probe.getBoundingClientRect().width;
  probe.remove();
  const cardBox = root.getBoundingClientRect();
  const contentEnd = cardBox.right - inset;
  const title = root.querySelector(".chat-card-title, .approval-heading [data-surface-title], .approval-heading");
  const titleInput = root.querySelector(".approval-edit__name input");
  const sentence = root.querySelector(
    ".approval-sections > .text-sm, .approval-sections > .approval-edit__about"
  );
  const error = root.querySelector(".arden-field-error, .approval-sections .inline-error, .approval-sections [role=alert]");
  const factLabel = root.querySelector(".layout-approval-facts");
  const rowLabel = root.querySelector(".disclosure button, .disclosure [role=button]");
  const round = (value) => (value === null || value === undefined ? null : Math.round(value * 100) / 100);
  const boxRects = allBoxes.map((box) => box.getBoundingClientRect());
  return {
    cardLeft: round(cardBox.left),
    cardRight: round(cardBox.right),
    boxFromLeft: boxRects.map((rect) => round(rect.left - cardBox.left)),
    boxFromRight: boxRects.map((rect) => round(cardBox.right - rect.right)),
    textInset: round((titleInput ? inputStart(titleInput) : textStart(title)) - cardBox.left),
    buttonInset: round(cardBox.right - (buttons.at(-1)?.getBoundingClientRect().right ?? 0)),
    buttonToBottom: round(cardBox.bottom - (buttons.at(-1)?.getBoundingClientRect().bottom ?? 0)),
    titleText: round(titleInput ? inputStart(titleInput) : textStart(title)),
    sentenceText: round(textStart(sentence)),
    typedText: fields.map((input) => round(inputStart(input))),
    errorText: round(textStart(error)),
    factLabelText: round(textStart(factLabel)),
    rowLabelText: round(textStart(rowLabel)),
    fieldBoxEnd: boxes.map((box) => round(box.getBoundingClientRect().right)),
    lastButtonEnd: round(buttons.at(-1)?.getBoundingClientRect().right),
    contentEnd: round(contentEnd)
  };
};

const browser = await chromium.launch({ executablePath: SHELL });
const rows = [];
for (const theme of ["light", "dark"])
  for (const card of CARDS) {
    const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, colorScheme: theme, reducedMotion: "reduce" });
    const page = await context.newPage();
    await page.goto(`http://localhost:5411/?${new URLSearchParams({ theme, ...card.params })}`);
    await page.waitForSelector("#card [data-card-actions]", { timeout: 30000 });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(600);
    if (card.open) await page.getByRole("button", { name: card.open }).first().click().catch(() => undefined);
    if (card.fail) {
      await page.evaluate(() => {
        window.__save = "fail";
      });
      const typed = page.locator("#card input[type=password]").first();
      await typed.fill("typed-secret-value-123");
      await page.getByRole("button", { name: card.fail }).click();
    }
    if (card.refuse) {
      const { button, ...answers } = card.refuse;
      await page.evaluate((values) => Object.assign(window, values), answers);
      await page.getByRole("button", { name: button }).click();
    }
    await page.waitForTimeout(500);
    const measured = await page.evaluate(measure);
    const starts = [
      measured.titleText,
      measured.sentenceText,
      ...measured.typedText,
      measured.errorText,
      measured.factLabelText,
      measured.rowLabelText
    ].filter(
      (value) => value !== null
    );
    const spread = (values) => (values.length === 0 ? 0 : Math.max(...values) - Math.min(...values));
    const symmetric = measured.boxFromLeft.every((left, index) => Math.abs(left - (measured.boxFromRight[index] ?? -1)) <= 0.5);
    const ends =
      measured.fieldBoxEnd.length > 0
        ? [...measured.fieldBoxEnd, measured.lastButtonEnd]
        : [measured.textInset, measured.buttonInset];
    const corner = Math.abs(measured.buttonInset - measured.buttonToBottom) <= 0.5;
    const pass = spread(starts) <= 0.5 && spread(ends) <= 0.5 && symmetric && corner;
    rows.push({ card: card.name, theme, ...measured, pass });
    await context.close();
  }
await browser.close();

const cell = (value) => (Array.isArray(value) ? value.join(" / ") || "–" : (value ?? "–"));
console.log(
  "| Card | Theme | Title / sentence / typed / error / fact label / row label start x | Box from card left | Box from card right | Field box end x | Last button end x | Text inset (no field) | Last button to card end | Buttons to card bottom | Result |"
);
console.log("|---|---|---|---|---|---|---|---|---|---|---|");
const noField = (row, value) => (row.fieldBoxEnd.length === 0 ? cell(value) : "–");
for (const row of rows)
  console.log(
    `| ${row.card} | ${row.theme} | ${cell(row.titleText)} / ${cell(row.sentenceText)} / ${cell(row.typedText)} / ${cell(row.errorText)} / ${cell(row.factLabelText)} / ${cell(row.rowLabelText)} | ${cell(row.boxFromLeft)} | ${cell(row.boxFromRight)} | ${cell(row.fieldBoxEnd)} | ${cell(row.lastButtonEnd)} | ${noField(row, row.textInset)} | ${cell(row.buttonInset)} | ${cell(row.buttonToBottom)} | ${row.pass ? "pass" : "FAIL"} |`
  );
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(rows, null, 2));
process.exit(rows.every((row) => row.pass) ? 0 : 1);
