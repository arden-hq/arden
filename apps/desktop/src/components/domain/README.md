# Domain widgets

Shared widgets that read a store, call an action or fetch, used by more than
one feature (or by another widget here). They compose the props-only
primitives in `../ui`; `../ui` never imports them, except that
`MarkdownRenderer` renders `DestinationLink`, `LocalFileLink`,
`MemoryLink` and `RemoteImage` directly.

A store-aware widget with a single consumer lives in that feature instead.

- **AskBlock** (+ **FocusAsk**) — an agent question with its choices and answer, composed through AskShell and its closed AskPart roles. Card layout owns conditional spacing; these widgets retain drafts, timers, choice/Focus routing and callbacks.
- **TaskApproval** / **ConnectionRequest** — Task held effects retain run navigation, glyph/draft/error tracks and their result-parent separators. ConnectionRequest shares content rhythm and CardActions across Chat and Task while each host supplies its heading. ApprovalDecisionRow keeps security state, identity and controls; CardContent supplies the same faded payload/fixed-actions boundary to every approval host, with chat/document tracks owned by the actual parent. Browser permission, iPhone pairing and Memory rename retain their own host geometry.
- **ModelPickers** — the chat, settings and automation model pickers.
- **ActivityRows** — the rows of an activity trace.
- **TaskResultContent** / **WikiLinks** — a task's result, and memory-link navigation for Markdown inside it.
- **DestinationLink** / **LocalFileLink** / **MemoryLink** — the app, file and memory links Markdown renders.
- **preview/** — the one hover card for an object with content (`usePreview`): which links preview (`previewTarget`), one source per kind behind one cache (`previewSources`), the shared hover timing (`useHoverPeek`). AnchoredPopover owns its default12 perimeter and complete hover boundary; the clamped, non-scrolling body owns grid/gap without a second inset.
- **RemoteImage** — a remote (https) image in prose: until it is shown, an empty image slot in its place with its site, Show image and Always show; it loads only on a click or for a site you chose, so a model-written address cannot send data on render.
  Its policy (`remoteImages.ts`: which addresses still wait, Show for a set) also gates the photos of answer blocks: one `RemoteImageCard` stands for every waiting image of a part, over a gallery's slots or above a row of picture cards.
- **ThemeToggle** / **SidebarToggle** — the light/dark toggle and the side-rail toggle.
- **session-menu/** — a session's context menu, its hook, and the rename field.
- **rules/** — a list of permission rules: the row (`PermissionRuleRow`, drawn in its surface's own row), the one Add rule menu, the grouping by decision and the read-and-write hook; Settings, Permissions and a Space's setup both use it.

- **SourceList** — one source metadata resolver/retry and SourceRow naming/routing/unavailable/original-reference owner. FactValueContext selects compact value text with adjacent details; full collections retain PanelRows without a per-feature source renderer.
