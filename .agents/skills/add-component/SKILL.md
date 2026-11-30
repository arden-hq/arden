---
name: add-component
description: Use when the desktop app needs a new UI control, row, menu, overlay, or shared component in apps/desktop.
---

# Add a UI component

Use this when the desktop app needs a control, row, menu, overlay or other UI piece.
It is one real change shown file by file: `ValueTrigger`, the raised value with a
chevron at a row's end (old repo commit `15a0327e1`, four files). Do the steps in order.

## 1. Look for one to reuse

Read `apps/desktop/src/components/README.md`: one component per role, the token
table and "Roles still missing". Then search by role, by class name and by behaviour:

```bash
grep -n -i "menu\|value" apps/desktop/src/components/README.md
rg -n "__value" apps/desktop/src --glob '*.css'
rg -l 'trailingIcon=\{ChevronDown\}|aria-haspopup="menu"' apps/desktop/src
```

The example's answer: no catalog row for a value picked from a menu at a row's end,
and two copies of that role. One was a `Button size="2xs" trailingIcon={ChevronDown}`
in `apps/desktop/src/components/domain/rules/PermissionRuleRow.tsx`, the other a value
and chevron in `apps/desktop/src/features/automations/components/AutomationSetupRows.tsx`.
So it needed a shared component on `Button`. Today the searches find `ValueTrigger`.

If a component has the role but lacks a size, state or slot, add that to it for every
screen, then go to step 4: list its consumers first (`AGENTS.md`, Blast radius), and
design it (step 3) only when the look changes. Never a second one: `RadioMenu` copied a `ContextMenu` entry with `checked`
and was retired (`82942de7d`).

## 2. Create it in the right folder

`apps/desktop/src/components/ui` holds primitives that read no store,
`apps/desktop/src/components/layout` owns spacing, and
`apps/desktop/src/components/domain` holds store-aware widgets (ValueTrigger is a
primitive). Never in `apps/desktop/src/features` or `apps/desktop/src/app`.

## 3. Design it in Paper

One Paper file per job, named for it; give its name and link at the top of your report.
The owner sees it before you write code. It shows every state (rest, hover, focus, open,
disabled, busy, long text), each size, light and dark, in its real parent (a row end, a
card), and the step 4 token behind each value. Invented values (60px rows) were rejected.
Show motion later on the real component. If Paper is not available, make one HTML page
in the ignored `.local/demos/<name>/` that links `apps/desktop/src/design/tokens.css`
and uses only its variables.

## 4. Build it from the basis

| Need | Use |
| --- | --- |
| Inset, gap | `Stack`, `Card`, `Section` in `apps/desktop/src/components/layout/Layout.tsx`; read `--surface-inset`, `--card-inset`, `--row-inset`. `--space-*` only inside `apps/desktop/src/components/layout` |
| Radius | `rounded-control`, `rounded-card`, `rounded-tag`; a structural fill takes `CORNER` from `apps/desktop/src/components/layout/corners.ts` |
| Colour | `--ink`, `--muted`, `--line`, `--accent`, `--danger`, `--state-hover-bg`, `--control-bg`, `--field-bg` in `apps/desktop/src/design/base.css`. Never `--ramp-*` |
| Size, type, icon | `--control-size-2xs` to `--control-size-lg`, Button `size`, `--type-*` roles, `ICON` from `apps/desktop/src/lib/theme/icons.ts` |
| Motion | `MOTION`, `EASE_OUT` from `apps/desktop/src/lib/motion/tokens.ts`; in CSS `var(--motion-base)`, `var(--smooth-out)`; exits use `useExitDeadline` from `apps/desktop/src/lib/motion/presence.ts` |

Why: a fixed grey control vanished on dark dialogs and became `--control-bg`
(`8874612`); a one-case bottom padding was deleted for one surface inset (`563eaf4d8`).
ValueTrigger adds no value of its own. `apps/desktop/src/components/ui/ValueTrigger.tsx`:

```tsx
    <Button
      size="2xs"
      trailingIcon={ChevronDown}
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={open}
      active={open}
      disabled={disabled}
      onClick={onOpen}
    >
```

## 5. Move every copy onto it

Replace each copy from step 1 and delete it. The row end in `PermissionRuleRow.tsx`:

```tsx
                  <ValueTrigger
                    label={`${RULE_DECISION_WORD[rule.decision]}: ${text}`}
                    open={menu !== null}
                    disabled={busy}
                    onOpen={(event) => setMenu(menuUnder(event, "end"))}
                  >
```

The commit also added a guard row, today in `apps/desktop/contracts/surface-controls.mjs`.
Run `just ratchet` after you delete copies. Then add the catalog line the README requires:

```
| Value trigger | `ui/ValueTrigger` | A value chosen from a menu at a row's end ("Allow ⌄"): the raised value with its chevron, in the row's end track as kind `value`. |
```

## Check

Name your new file and every file you changed:

```bash
node tooling/lint.mjs apps/desktop/src/components/ui/ValueTrigger.tsx apps/desktop/src/components/domain/rules/PermissionRuleRow.tsx && node tooling/css-tokens.mjs && echo ok
```

It takes about 5 seconds and must end with the line `ok`.

What each failure means:

- `Corners use the named rungs`: a `rounded-[7px]` or stock radius. Use a rung (step 4).
- `opens from ValueTrigger` or another one-owner message: you rebuilt a component that exists.
- `N padding/margin/gap/radius declarations (baseline M)`: spacing or a radius outside `apps/desktop/src/components/layout`.
- `a raw length or curve in "transition…"`: use the motion variables.
- `N raw colour`, `N raw size` or `N raw inline spacing (baseline M)`: a hex or `rgb()`
  colour, a `w-[37px]`, or an inline `style={{ padding }}`. Use the token (step 4).

This passes, so look for it yourself: a copy of a component with no guard row.
