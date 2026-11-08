# UI primitives

Use these shared components to build desktop panels, rows and fields.
Each component file documents its props; this file details the primitives.
The one component per role is in the catalog, `../README.md`.

Primitives take props. They do not read stores, call actions or fetch data.
ESLint bans runtime `@/stores|actions|api|session-sync` and
`@/components/domain` imports here; type imports are allowed. Shared widgets
that need a store belong in `../domain`. Single-feature widgets belong in
that feature.

## Buttons and actions

- **Button** renders a text button by default. It accepts variants `primary | secondary | ghost | quiet | danger`, sizes `2xs | xs | sm | md | lg`, `leadingIcon`, `trailingIcon` and `active`. Text buttons default to `md`. With `iconOnly`, it renders a square icon control, defaults to `sm` and accepts `iconTone faint|muted|primary|secondary`, `shape square|circle` and `danger`. Its `title` supplies the Tooltip and accessible name. `iconFootprint inline|row` owns the closed 16×16 / 26×22 compact lanes, their glyph sizes and 24px hit floor; standard sm retains 28×28. Parents read the same dimensions and bearing through `layout/control-metrics.css`. `textRole metadata|inline|add|toolbar` owns unboxed metadata, unboxed medium-weight note actions, dense add lanes and toolbar text that collapses at 46rem. `tone accent|danger` preserves semantic ink independently of shape.
- **ConfirmAction** opens a confirmation popover from an icon or text trigger. The popover shows the question, Cancel and the confirmation action. Props include `label`, `description`, `confirmLabel`, `tone danger|neutral` and `onOpenChange`. Both triggers compose Button; the icon keeps DynamicIconSwap, closed compact lanes and the external-anchor/ref contract.
- **CopyButton** copies `text`, supplied directly or read by a function. It composes icon-only Button and preserves the copied glyph/tooltip through `useCopy`. The unused chip branch is retired.
- **Kbd** renders keyboard keys. It accepts `keys` as a string such as `⇧⌘H` or a list, `variant key | text` and `joint`. Use `MenuShortcut` in a menu row.

## Form inputs

Use the shared `.input-field` / `.input-field-sm` styling through these components.
Bare `<input>` and `<textarea>` elements are allowed only for fields without a
box, as listed in contracts/components.mjs.

- **FieldGroup** is Input/Textarea's one closed label/help/error scaffold and ARIA message owner. Input retains separate help/error IDs and animated error exit; Textarea retains its shared message ID and immediate error. `layout/field-controls.css` owns sibling rhythm, while foundation supplies actual padding/border metrics. LabeledField remains the distinct ARIA group for caller-provided non-text controls.
- **Input** renders a labelled `<input>` with label, help, error and size props. Closed `appearance="contained"` keeps a native interior bare inside a shared structural field host; `fieldHostAttributes` applies the same canonical Input border/focus/invalid paint to that existing box. Closed `appearance="sentence-number" | "sentence-time"` keeps short centered numeric/time values at their intrinsic width and small-size height floor. These bare token roles exclude slots/clear/command sizing. The field's real padding and border publish its hang; labels/help consume the same metrics. **Select** uses `appearance="sentence-word"` for a content-sized sentence value. `layout/field-controls.css` owns these interiors; trigger rows never override descendants.
- **Textarea** renders a labelled `<textarea>` with closed boxed/inline appearances. Foundation owns both state treatments and publishes ordinary/small/inline interior metrics; mail edits use inline appearance with their read-only message typography on the same parent.
- **SearchInput** includes the search icon, input, clear control and busy state. Use `onClose` when search replaces another control; Escape and the X close it. Use `size command` for a sheet's field. `inputProps` carries the combobox role and keys.
- **Tabs** with `variant="segmented"` shows 2–4 exclusive options in a capsule track with a sliding pill. It also accepts `options={[{value,label,icon,tooltip,shortcut}]}`.
- **Checkbox** accepts `checked` and `onChange(checked)`. `readOnly` keeps full ink for a checklist; other disabled boxes dim. Use **SwitchControl** for a setting that applies immediately. A contract rejects bare `type="checkbox"`, `role="switch"` and `arden-checkbox` classes.
- **CheckboxRow** (`../layout/CheckboxRows`) places a checkbox with plain/rich label, optional detail and end action on the first text line. **CheckboxRows** supplies report frame/insets and **CheckboxPreview** follows its text track. Text clicks forward to the native input; nested actions and links keep their own behavior. No per-checkbox offsets.
- **Swatches** has closed `size="standard" | "compact"` and `appearance="plain" | "outlined"` props, with one gap/ring/wrapping implementation. It has no class/style geometry override.
- **MultiChoiceGroup** / **MultiChoiceOption** (`../layout/MultiChoiceGroup`) place independent compact pressed options such as scheduled days. They keep native button focus and multi-select semantics.
- **EditableTitle** (`../layout/EditableTitle`) supplies closed page-head and card-title roles over InlineEditField. Its head and field read the same intrinsic title inset. Row/rail hosts remain distinct roles; automation selects the card role and its parent places the shared title interior.
- **NoteInput** / **NoteTextarea** render notes, comments and feedback directly on a card, without a box. NoteTextarea merges its native public ref with the existing shared fade on the actual capped textarea; controlled/read-only values, focus and handlers remain native.
- **SwitchControl** uses FF-tactile knob shape changes on hover and press, plus dragging to toggle. Pair it with a `Tooltip` for help text instead of expanding the row.
- **Slider** uses the filled-bar design, option C. It displays the value inside, shows dots for ≤10 stops and accepts named `stops`. Press the value to enter an exact number. Settings numbers and the composer's effort scale share this component.
- **SliderSkeleton** renders the slider's loading box.

## Feedback and status

- **Meter** displays an amount using `value`, `max` and `tone` from the status tokens. Its `size` values are xs 3 / sm 4 / md 6 / lg 10 / xl 26 px, and it accepts `role progressbar|meter`.
- **SegmentedMeter** displays the same bar in parts. Each entry in `segments` has `value`, `color` and `title`. A contract rejects local tracks, fills and progressbar roles.
- **Callout** displays an alert or notice with `tone bad|warn|ok|neutral`, icon, title and action.
- **Badge** renders a static label chip with `tone`, `size`, `variant` and `icon`.
- **Chip** is a label that can be pressed.
- **StatusMark** renders a status with `kind dot|word|glyph` and `tone ok|warn|bad|accent|neutral|ink`. A contract rejects local tag, pill and dot classes.
- **EmptyLine** gives a list or palette one muted sentence and at most one action. Use `centered` for a pane or `emptyLineClass` for cmdk/Base UI empties. The css:tokens check rejects new `*__empty` classes.
- **InlineError** displays a failure or status note at 13 px, with optional Retry or `action`. Use `tone bad` for danger with `role=alert`, or `muted` for a status note. InlineError/Callout own notice alerts. Rich transcript ErrorMessage and pre-shell ServiceCantStart are documented distinct alert roles; contracts/components.mjs lists these exceptions. Use Callout for a titled failure.
- **EmptyState** displays a whole-page empty state with icon, copy and action. The store-connected home screen lives at `features/home/components/Home.tsx`.
- **ErrorBoundary** contains render crashes in one subtree. Its `label` identifies the subtree in console output and reports. `resetKey` clears an error when the rendered identity changes. `fallback` replaces the default panel, which offers Retry, Reload window and Report problem. Custom fallbacks receive `report` too. Wrap independently recoverable content, such as a transcript turn or Markdown parser, rather than wrapping only the whole app.

### Loading

Use Skeleton for a block, LoadingMark for a region, Spinner inline and DotLoader
for a run. Do not add a bare "Loading…" line.

- **Skeleton** announces "Loading" itself, or once for a `SkeletonGroup`.
- **Spinner** renders the shared turning ring with `size` and optional `delay`. Its `label` announces the inline wait.
- **LoadingMark** with `useLoadingSlot(loading)` handles a slot waiting for a round trip. It shows nothing for 260 ms, controlled by `loadingShowDelay`, then a `LoadingOrb` beside one line of shimmering words. The orb uses the Space's appearance, so LoadingMark lives in `components/domain`. The loader stays visible for at least 180 ms, controlled by `loaderMin`. Render the slot's content on `!holding`.
- **DotLoader** shows six dots in a 16/20px icon slot. It accepts `variant drip|click` and `chroma none|motion|radial`. CSS steps through baked frame strips without per-frame script. Re-bake with `node scripts/bake-dot-loaders.mjs`; the demo is at `/dev/dot-loader-demo.html`.
- **RunDotLoader** is the live strip's loader for a whole run. It accepts `work model|tool` and `paused`. It drips while the model works and clicks while a tool runs, switching to a wave after a tool phase exceeds 6 s. While the run waits on someone, it stops at the ring. Motions hand over at their shared ring.

## Overlays and menus

- **Dialog** owns the portal, scrim, focus, dismissal and panel. It accepts `size` sm|md|lg|xl|xxl|fit, `fullHeight`, `origin`, `elevated` and `header`. Its body scrolls by default; `scroll={false}` lets children own their layout and scrollers. PageModal, SystemSheet and ExpandSheet compose this shell.
- **PageModal** selects `Dialog scroll={false}` for content that owns its layout and scrollers. It accepts the shared dialog size, header, focus and dismissal options.
- **AnchoredPopover** anchors to a cursor or trigger and accepts `variant menu|context-menu|popover`. Menu4/default12/tight4/none0 share one published/physical inset, transferred to the scroll body when capped. Its two mouse-boundary handlers reach the actual panel, including its inset.
- **Tooltip** displays help on hover.
- **MenuItem** renders a menu or popover row over ListRow's chassis. The menu parent publishes row inset/gap in `layout/menu-item.css`; **MenuHeading** consumes that same content line. **ContextMenuItem** keeps conditional leads and the held trailing lane. **MenuFieldRow** retains valid ListRow defaults outside anchored menus. Rich/rail rows retain their distinct body rhythm.

## Layout, lists and content

- **ListRow** owns `.list-row` and accepts `lead`, `label`, `detail`, `cell`, `meta` and typed `end`. Its `density` follows the control ladder at compact 24, regular 28 or tall 40. Other props include `selected`, `highlighted`, `disabled`, `tone` and `quiet`. `panel` with `open` expands content below the row through Collapse. It owns hover, selection, inset focus and unavailable states. Shared row parents own density, insets and columns; features pass semantic roles and content. The `css:rows` check rejects local fills or radii. `PanelRow` consumes PanelRows tracks; Settings uses SettingsRows adapters over ListRow. Palette and switcher keep their distinct shared row parents.
- **ListColumn** contains a list.
- **RowList** places aligned `ListRow` slots (`lead`, `before-N`, `body`, `cell`, `meta`, `end`). Columns use closed `content | fill` sizes and optional `narrow: "hide"`. The parent owns insets, gaps and the centered `comfortable` 40px row size. Expandable rows retain these tracks through shared Collapse.

- **Disclosure** is the one fold: a `ListRow` line (`label` with its chevron after the words, `meta`, `density compact | regular | tall`, `wrap`, `end`, optional `headingLevel`) over **Collapse**; controlled (`open`, `onOpenChange`) or `defaultOpen`, `lazy` for a costly body, `aria-expanded` and `aria-controls` set. The line sits on the surface's fill line (its words start and end where the cards beside it do) and its hover fill reaches out past them. A folding section is `Section` `fold` (components/layout), the section skin; rail section headers, trace rows and the Processes table are other roles (see ../README.md).
- **Collapse**, **Tabs** with **TabPanels**, and **PickerRow** provide shared layout controls.
- **Markdown** renders prose through its single streaming/settled renderer. `MarkdownDocument` composes file Properties and prose through ReadingDocument. Typeset owns prose flow, including the whole GFM table block; `layout/table-layout.css` owns distinct GFM/native Settings/schema-answer geometry without changing their interaction implementations.
- **CodeBlock** keeps one actual faded pre across streaming, near and far branches. Its frame paints outside the mask and shared HoverActions keeps Copy outside scrolling text; lazy highlighting and diagram fences retain their owners. **CodeWell** keeps its single painted frame/faded pre and padded/statement/capped modes; closed `presentation="reading"` lets Task evidence use the outer reading cap without a host reach-in. `layout/content-layout.css` owns code geometry, including standalone cap defaults and the approval parent's inherited nested-cap mode.
- **ChartLayout** consumes the serialization-safe chartPartAttributes/stackAttributes recipe for shared legend/key/tip/plot anatomy. React imports `layout/chart-layout.css`; srcdoc injects that same sheet alongside shared Stack and hairlines. React and both sandbox chart-tip shells consume the same pure chartTipShellAttributes identity, default popover inset and canonical corners; srcdoc injects corners.css and snapshots its menu/shell/row/floor dependencies. Ordinary sandbox tooltip padding/radius excludes chart tips. Both sandbox paths and generic reuse use one painted frame/inner-body adapter with the same serialized scrollFadeRuntime and scroll.css as React. Replacement, close and removed anchors release the fade binding. Caps and passive pointer behavior remain; access to overflowing passive content remains an explicit owner decision. Charts retain series/type/paint and plot marks/sizes; interactive legend reset/focus/disabled treatment remains distinct.
- **DiffReview** delegates fixed head/actions, one both-axis faded scroller and closed framed/bare/split/stacked pane rhythm to `layout/DiffLayout` and `diff-layout.css`. Raw content grows without a nested scroller or clipping; its line-number and --diff-inset code tracks remain distinct. It provides the shared review shell. Memory edits pass complete before/after Markdown plus server operations. Tool approvals use raw-only mode with a server-authored `rawPatch` and omit `operations`, so they never display or apply memory effects. Raw rendering is lazy-loaded and keyboard-accessible. It wraps full-file comparisons and shows a unified patch's hunks without file headers. The host supplies the title; DiffReview names files only for a rename. Use `bare` when the host already provides a frame, as change sheets and Details cards do. The server remains authoritative for every mutation.

## Motion

- **Reveal** wraps rows with rise-in and dissolve motion.
- **BlurSwap** rolls overlapping text.
- **AnimatedNumber** animates numeric reels and supports interruption.

## Timeline

**ThinkingStep** renders one step in a vertical "thinking" timeline. A gutter
`node`, an icon or dot, sits at the top of the row with a connector below it.
`last` hides the connector. The label and optional description stack to the
right. Both the live tail and settled view use this component. It renders spans,
so it is valid inside a `<button>`. The activity trace combines it with
`operationLabel`, which maps a tool kind to a natural-language verb and icon.

## Hooks

Each hook has one file under `src/hooks`.

`useFocusTrap`, `useEscapeKey`, `useReanchor` for overlay positioning,
`useListNav` for roving keyboard focus, `useMutationState` for busy/saved/error
states, `useTimeoutFlag`, `useTimeTicker` and `useVisibilityPoll`.

## CSS primitives

`styles.css` defines `.input-field` / `.input-field-sm` for input styling,
`.list-row` for ListRow and `.surface-*` for elevation.

## When to use a primitive

Feature code always composes a primitive: `../README.md` names the one
component per role, and its guards baseline every raw `<button>`, `<select>`,
`<a>`, widget role and portal still in `features/` and `app/`. When no
primitive fits, add a sibling component here (and its catalog line) rather
than a local copy or a wider base.

## Facts and reading documents

FactList has closed kind/layout/children props. Fact, FactChip and FactChips retain their own DOM attributes. All four list modes and the independent chip-strip geometry live in `../layout/fact-list.css`; chip paint stays in `fact-list.css`. FactField places a shared Input by its published ink metric, and FactValue places a shared Button beside a reset or lock hint. FactSpan owns block/subgrid spans and presence refs. Properties retains its nested/edit/fold behavior; ReadingDocument places its metadata, optional notice and prose in both MemoryNote and MarkdownDocument. Rendering and interaction acceptance remain deferred to the final owner review.


Ordinary Ask/proposal, trigger-add, Browser takeover, HandNote and Inbox word actions use Button. Their host retains grouping, grid placement, reveal and window mechanics. Links and intrinsic Kbd remain semantic inline content. Composer/Recipe owners, note/feedback parents and Ask/CardParts are documented below;


Family4b navigation contracts: Tabs/Tab, TabIndicator, NestedView layers and TabPanels have closed geometry APIs. `TabsGroup` supplies sidebar groups/labels/rows; `overflow="scroll-capped"` supplies nonshrinking10rem-capped browser tasks. `TabPanels size="height"` supplies height only; `size="fill"` supplies relative positioning plus width/height. Neither adds a perimeter. NestedViews menu-form preserves Task's existing form-like perimeter; peek layers retain custom heads and viewport caps. Toolbar browser/terminal chrome roles preserve distinct original boxes; visible-end bearing alignment remains a final owner design comparison.

`useSelectionIndicator` and TabIndicator are the sole React geometry/render path for segmented/sidebar Tabs and Memory's optional native toggles. They use offset-parent layout boxes, not transformed client rectangles, and observe choices, content, ancestors, resize and fonts. The shared selection-track layout owns actual inset/gap and indicator placement; `layout/corners.css` publishes the coupled corner. Independent instrument actions use Button, including its closed padded icon footprint for More, while the capsule parent owns narrow placement. Complete DocumentTabs shells, refs, overflow/+N measurement and native tab semantics remain unchanged; Memory consumes the independent document-strip block-size token. No guards or other verification were executed, and all visual acceptance remains deferred.

## Asking and settled cards

- **AskShell** owns heading, capped EdgeScroll payload, status slot and fixed action parent. **AskPart** exposes only detail/answer/timer/choices/status roles; `layout/card-layout.css` owns their spacing and nested column track. AskBlock and FocusAsk supply content and behavior. The footer parent publishes `data-card-actions` once; dock pager reservation stays there.
- **SettledCard** owns the fitting, joined history frame; **SettledCardSection** and **SettledCardPart** own content rhythm. **ChoicePills** supplies a noninteractive answer part only when pills exist. AnsweredFold, ProposalFold, CapabilityCard and DoneActionCards share these owners; no-action proposal states pass an actual null action.
- **CardHead** keeps its conditional meta/title6 rhythm in one implementation, including context-only, title-only and trail-with-title. **CardFoot** owns wrapping, end alignment and optional native submit/Escape scope. Their nine head and ten foot source expressions include FeedbackPanel and SpaceLookPicker; parent payload/security tracks remain distinct.
- Dynamic answer **BlockStack** uses shared `stackAttributes` with schema s/m/l mapped to sm/md/lg. Its closed panel flag places tab content; there is no caller class escape. The schema-specific no-hover list, whole-button checklist and visual/option grids share common parent geometry while retaining their distinct tracks and interaction contracts.

Transcript surrounds use layout/transcript.css: phase/turn/head-history/lane parents place QuestionTimeline, proposals and work outcomes. AskStack has no outside margin; its one current caller is QuestionTimeline. Ask/settled interiors stay in card-layout.css. MessageContent/Bubble place Quote siblings; Quote keeps intrinsic divider padding and standalone measure. Source-only migration; final rendered review remains deferred.


ComposerLayout's closed full/compact/capture roles own tracks and fallback room while the full composer retains measured body/input-row/control-space authority. ComposerControls/Toolbar also serves QuickCapture; ComposerFoot and attachments retain the peek8 perimeter outside the painted inline field. ComposerPickerLayout owns composer-relative placement, caption/status/footer/hints and the actual ListRow word track. RecipeMessage owns edit/preview's shared border-aware interior and tool-row placement. RichTextField merges its internal fade ref with the public editable ref; boxed appearance paints a separate arden-field frame, with canonical focus/invalid paint in foundation.css. PlainTextField remains its caret-preserving controlled adapter. The shared fade measures input changes after a capped editor stops resizing. Note/feedback hosts use the parents below. All compiler/runtime/rendered/installed acceptance is deferred.


**CardContent** is the single house-faded payload plus fixed **CardActions** composition for asks, proposals, approval decisions and open security lists. **CardActions** alone emits `data-card-actions`; pager reservation is on that parent once. Ask BlurSwap, secret native form, existing headings and all decision callbacks remain with their hosts. `layout/card-layout.css` owns their closed tracks and conditional sections, including inset mail/calendar/general/command separators with no line before subject. Native browser/iPhone/Memory decisions receive no chat inset. Automation uses EditableTitle card, FactList/ApprovalFacts and canonical Textarea interiors. Mail read/edit text shares one parent type; editor remains a zero-inset document host. Capability retains ordinary flowing security-list semantics without a new tab stop or viewport cap; its settled form is unchanged. Source-only migration; all rendered and runtime acceptance remains open.

Layout ownership: FeedbackBody, ProblemReportLayout, NoteCard/NoteContent/HandNoteHost, FirstRunPage/Column, TourPanel/Text, ServiceColumn/RecoveryPanel, ToastLayout, HomeRoom/HomeOfferLayout and EmptyMessage own their concrete parent tracks. NoticeSlot places terminal, Memory and permission notices; raw rule, redirect and proposal failures use InlineError. SplitAction composes Button for the Home commit/destination pair. Rendering, interactions, compiler/runtime delivery and the Home gallery fade comparison remain open.
