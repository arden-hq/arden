# Writing Arden's copy

Rules for every word Arden shows or sends to the owner: desktop and iOS UI,
notifications, server notices, and the prompts that teach the model how to
write to the owner.

## Say what is asked, or nothing

When Arden asks, show the question or the action itself: "Send the
email to Sam?", "Reconnect GitHub", the question's own words. Where a state
must have a word, use a plain one: Asking, Paused, Approval, Connection. When
nothing is pending, say nothing.

## Rules Arden takes from Vercel

From the copywriting section of the
[Vercel Web Interface Guidelines](https://vercel.com/design/guidelines#copywriting):

- **Active voice.** "Arden used the whole token budget", not "The budget is
  used up".
- **Concise.** Use as few words as possible. Compact rows stay on one line.
- **Action first.** "Reconnect to resume", not "Connection required".
- **Second person.** Address the owner as "you". Arden's own lines speak about
  Arden in the third person.
- **Numerals for counts.** "3 Tasks", "1 request to review", not "One request".
- **A space between a number and its unit.** "10 MB", "5 s". Use a
  non-breaking space where the line can wrap.
- **Errors show the way out.** Say what went wrong and what to do next:
  "Couldn't open the approval. Open the chat to answer it."
- **Specific labels.** A button names its result: "Save cap", "Review",
  "Allow once", never "Continue" or "OK".
- **Consistent nouns.** One name for one thing: Task, Space, Automation, Inbox.

Permission decisions use **Allow once**, **Always allow**, and **Deny**.
Email and Calendar content cards use the tool’s action (such as **Send** or
**Create and invite**); their standing grant is the **Always allow** button in the same row, its reach in the button's tooltip.
`ApprovalDecisionRow` owns their buttons, scope line, and optional denial reason.
Show only supported choices. Scope belongs beside the buttons; opening a
decision is **Review**. Decided states use **Allowed** and **Denied**, retaining
who decided and any saved rule. Outcome checks keep factual completion answers;
Settings policy controls keep **Ask** for the choice to request permission.

## Where Arden differs: sentence case

Vercel uses Title Case (Chicago style) for headings and buttons. Arden uses
sentence case everywhere: "New chat", "Save cap", "Questions & approvals".
Product nouns keep their capital (Task, Space, Automation, Memory), as do
proper names. This is an open question for the owner; until the owner decides,
keep sentence case.

## House rules

- Names, sizes and states only. No explainer lines that describe what a
  control does in general. A guard holds the common shapes
  (`apps/desktop/contracts/copy.mjs`, patterns in `tooling/copy-words.mjs`);
  the sweep is in `tasks/ledgers/frontend-reference-study/explainer-sweep.md`.
- Labels and headings are sentence case; no label is uppercased by CSS. The
  ellipsis is the one character "…", never three dots (a guard holds it).
- No chains of fragments joined by dots ("foo · bar · baz"). Write one short
  plain sentence.
- Name the thing in words, never by a plan label ("A1", "step 3").
