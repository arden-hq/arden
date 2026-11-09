# iPhone alignment pass (pt, measured from simulator screenshots, 3 px per pt, iPhone 18 Pro Max)

The passes below are a dated history; a later pass overrides an earlier one. The current state is the last pass (Eighth). Earlier passes mention `SearchField`, `RowChevron` and `minimumScaleFactor`; all three are gone, and `ios-layout.mjs` now rejects `.minimumScaleFactor(`.

Shared owners added in `apps/ios/Arden/Design/Theme.swift`: `Metrics.inset` 20, `Metrics.control` 48 (the native large button),
`Metrics.fieldLine` 38, `Metrics.roundAction` 34, `Metrics.controlGap` 8, `Metrics.mark` 64, `Metrics.dot` 8,
plus `StatusDot` and `RoundAction`.

| # | Site (class) | Before | After |
|---|---|---|---|
| 1 | Composer / dock / Deny / slide track left+right edge vs transcript, diff card, nav buttons, Spaces rows | 12 vs 20 | 20 everywhere (all one `Metrics.inset`) |
| 2 | Composer send button vertical centre vs pill centre (1 line) | 1.7 low (top gap 14, bottom 10.7) | 0.0 (top 8.3, bottom 8.3) |
| 3 | Send vs Stop button, bottom padding | 4 vs 2 (different centres) | one `RoundAction`, same slot, 34 circle |
| 4 | Send button size: composer vs Arden-page answer field | small prominent circle (~25) vs regular (~34) | both 34 via `RoundAction` |
| 5 | Row heights in one stack: choices / composer / Deny / track / answer field | ~51 / 50 / 52 / 52 / 39 | all 50 (`Metrics.control`); measured 49 to 50 with outlines |
| 6 | Gap between choices and answer field in the Arden-page card | 8 then 10 (11 measured) | 8 everywhere (`controlGap`) |
| 7 | Ask card vertical inset vs letter card | ask card +6 pt top and bottom extra (top 29 to dot centre, bottom 21) | 0 extra; ask 22.6 / 15, letter 17.4 / 16.7 (same container inset) |
| 8 | Mac capsule to composer gap | 6 | 8 (same as dock rows) |
| 9 | Arden mark above title, Welcome vs Pairing sheet | 64 vs 56 | 64 both |
| 10 | Pairing sheet bottom button inset vs sheet content | 24 vs 20 | 20 |
| 11 | Status dot recipe (Spaces row, ask header, Settings) | 3 copies | 1 `StatusDot` |
| 12 | Composer plus glyph and field text centre vs pill | plus 1.0 low | plus 0.5 low (glyph/cap-height only) |

Checked and left as is (within 1 pt): Spaces row orb 44 / name / time / dot, search field and clear button (both 44.8 tall,
inset 20), Settings and Notifications rows (all 52 tall, inset 20 from the system Form), approval sheet inset 20,
Mac asleep capsule centred (660 px of 1320), light and dark both measured.
Not re-shot after the change: Welcome, Pairing, attach menu, Space chats sheet (code-only change, native controls).

## Second pass (dark and the remaining screens, all measured after the change)

| # | Site | Before | After |
|---|---|---|---|
| 13 | Control row height: Deny / slide track / composer vs native large buttons (Connect 48.3, Welcome 48.3, choices) | 50 vs 48.3 | one `Metrics.control` 48 |
| 14 | Welcome button gap, Welcome and Pairing side edges | 10, 24 | `Metrics.gap` 8, `Metrics.inset` 20 |
| 15 | Notifications Space rows: orb-to-name gap vs Spaces list | 16.6 vs 12 | both `Metrics.markGap` 12 (orb `markSlot` 22) |
| 16 | Chats sheet: icon vs spinner width moved the names of working rows | 17 vs 20 | both in `Metrics.markSlot` |
| 17 | Mac capsule gap to composer, dock rows | 6 vs 8 | 8 |

Measured, nothing to fix (dark and light): Spaces rows and composer, Website dock, Arden page cards (card
insets 15 / 15 / 15.5), approval sheet (renders 0.964 scaled by iOS, Deny and track equal), Settings and
Notifications rows (52 pitch), search field (44 tall, inset 20), asleep capsule centred, empty state, Chats
sheet, attach menu (left edge 20), Welcome, Pairing sheet (Connect 48.3, edges 27.3 / 412.3 on a 424 sheet).

## Held by construction

- `bun run check:ios` (`tooling/ios-layout.mjs`) fails any number other than 0 inside `.frame(`, `.padding(`,
  `.offset(` or `spacing:` in `apps/ios/Arden`, except `Design/Theme.swift` and `Design/Spacing.swift`.
  Every former literal (about 100 sites) is now a `Metrics` or `Space` token; equal roles share one token
  (4, 3 and 5 to `xs`; 8, 9 and 10 to `gap`; 20, 22, 24, 28 for screen insets to `inset` or `Space.turn`).
  Visible side effects of merging: table cell padding 9 to 8, Welcome spacing 22 and 28 to 24, ApprovalSheet and
  letter spacing 14 to 16.
- `tooling/ios-align-check.py` measures screenshots and asserts equal height, centre and side edges to one pixel
  (1/3 pt, the screenshot limit): `python3 tooling/ios-align-check.py dock <chat-with-approval.png>`,
  `python3 tooling/ios-align-check.py welcome <welcome.png>`, or `all <dock.png> <welcome.png>`.
  Screenshots: `xcrun simctl io 6BAFA582-DE6F-4A81-8766-A8549C18D206 screenshot <file>`.
  Last run: dock and welcome pass in light and dark.

## Third pass (independent review, HEAD 2177cf77e: 55 failed checks at 31 sites)

Fixed at the shared source:
- One control height: `ControlButtonStyle` (`.buttonStyle(.control)` / `.controlProminent`, Design/Theme.swift) is a capsule exactly
  `Metrics.control` tall for one line; choices, Welcome and Connect all wear it (the system glass/prominent styles sized
  themselves 49 to 50). Arden-card choices now match the field width.
- The composer + is an `Image` in a field-line slot (was `Text(Image)`), the pill is a `.capsule`.
- Arden mark: SVG viewBox moved to the ink centre (247.18, 233.84), so it is centred in its 64 pt frame.
- One recipe for a mark or chevron against text: `HStack(alignment: .capCentre)` with `.capCentred(_:)` on the text
  (Design/Theme.swift, rounded to a device pixel). Used by the Spaces row (name, time, preview, dot, chat rows), the ask
  card (header dot and time, the chevron), the sender and quiet rows (icon in one `Metrics.markSlot`).
- Guard (`tooling/ios-layout.mjs`) now also fails a number in `Spacer(minLength:)`, `cornerRadius:`, `lineWidth:`,
  `.lineSpacing(`, `.font(.system(size:`, `.minimumScaleFactor(`, a `: CGFloat = N` declaration, and a factor or addend in
  size arithmetic (`* 1.7`, `- 40`); Motion.swift joins Theme.swift and Spacing.swift as a token home. Each rule was
  proved on a deliberate violation (15 cases, all caught). The slide track's constants, radii, strokes, leads, the glyph
  size, the orb and the photo preview are now `Metrics`/`Space` tokens.

Result on fresh light and dark shots of all 16 screens from the final build (`review2/`, 34 files):
`python3 tooling/ios-align-check.py review .local/demos/arden-ios-native/review2` prints `0 failure(s)`, 526 ok.
Output: `review2-align-check-output.txt`.

(Superseded by the fourth pass below: no check is print-only any more.)

`tooling/ios-align-check.py` needs the simulator's screenshots, so it is a manual command, not part of `bun run check:ios`
(which holds the token rules without a simulator). Run it after any layout change:
`xcrun simctl io 6BAFA582-DE6F-4A81-8766-A8549C18D206 screenshot <dir>/NN-name-light.png` for the 16 names listed at the
top of the tool, light and dark, then `python3 tooling/ios-align-check.py review <dir>`.

## Fourth pass (re-review of 14bf86dab: print-only checks, bypasses)

Every `system()` line is an assert again. The tool has no print-only check.
- Search: `.searchable` could not be aligned (its field-to-close gap is 11, clear-to-magnifier 4 against 6; no public
  modifier reaches them), so the list has its own `SearchField` (Design/SearchField.swift): a glass capsule, a magnifier, a
  clear button, a close button `Metrics.gap` away. The clear button is nudged by `Metrics.clearBearing` so its ink gap equals
  the magnifier's. The composer hides while it has focus, as before.
- Settings: the Keep awake toggle sits on the ink centre of its two-line label (`Metrics.toggleOptical` under the label).
  Notifications and Appearance draw their own trailing glyph (`RowChevron`, system indicator hidden, Appearance a `Menu`),
  pushed out by the symbol's side bearing so its ink ends where the toggles end (402).
- Done right edge in dark was the glass halo, a measuring error: dark glass is now measured by the pixels brighter than the
  ground (the halo is darker). The 2 px allowance for card choices is gone.
- Mac capsule: leading and trailing padding are `bubbleX` minus and plus `Metrics.capsuleBearing` so the ink balances.
- Sender icons: the check is now equal left edges (strict), no centre tolerance.
- Pairing: Connect's height is its fill coverage along a column (edge pixels count by how much they cover) and is compared
  with 48 times the sheet's own scale, the sheet's visible width over 440. No mark-based scale.
- Guard (`tooling/ios-layout.mjs`) closes: `.listRowInsets`, `.listRowSpacing`, `.safeAreaPadding`, `.contentMargins`,
  `.position`, `.scaleEffect`, `.shadow`, `.blur`, `.rotationEffect`, `EdgeInsets(`; `1e1`, `0x10` and `1_0` literals; calls split
  over lines (the file is scanned as one text, comments and strings blanked); an untyped `let x = 14` or `static let inset = 20`
  that is then used in one of those calls; and it scans `ArdenWidgets/` (tokens in `WidgetMetrics.swift`) and
  `ArdenNotifications/` as well. Each was proved on a deliberate violation (16 cases; a plain 0 passes).
- Still the reviewer's own tolerances, unchanged: 1 pt for the dock-to-composer gap, the scaled approval sheet's gaps (a sheet
  is scaled by iOS), the Agent sheet's Done gap and the empty state's band centre, 0.5 pt for the scaled Deny-track gap.

Run: `python3 -I tooling/ios-align-check.py review .local/demos/arden-ios-native/review4` prints `0 failure(s)` (538 ok, 0 sys),
output in `review4-align-check-output.txt`. Fresh light and dark shots of all 16 screens from the final build.

## Fifth pass (native controls back, tolerances out)

The app wears Apple's controls again: `.searchable` (pull-down drawer) and the Settings Notifications link and Appearance
picker with their own chevrons. The custom `SearchField` and `RowChevron` are gone. Kept: the Keep awake label's
`Metrics.toggleOptical` (our text meeting the system toggle), the Mac capsule's balanced padding, `ControlButtonStyle`.

Inside a system control, Apple's geometry: not measured. Removed from the checker: the search field's gap to its close
button, magnifier and clear-button centres and the clear/magnifier gaps; the Notifications chevron and the Appearance
up-down chevron (centres and right edges), the toggle-to-chevron trailing edge; the empty state's description line centre
(`ContentUnavailableView` text ink is asymmetric: leading T, trailing full stop). Where our content meets a system control it
is still asserted: the search field and close button edges against the 20 pt inset and each other's height and centre, the
results below it, toggle centres against our labels, Done's edge, every row's label against its row.

Tolerances removed (no check has a tolerance above one screenshot pixel, 1/3 pt): the dock-to-composer gap, the approval
sheet's side gaps and its Deny-to-track gap (now the sum of uncovered background between the two fills with edge pixels
counted by coverage, 7.72 against 8 x sheet scale 7.71), the Agent sheet's Done gap. Measured on fresh light and dark shots of
all 16 screens: `0 failure(s)` (`review5/`).

## Sixth pass (other widths, one checker)

`tooling/ios-align-check.py` now reads any screen width. Every check is still written in reference points (440 x 956:
inset 20, centre 220, composer at the bottom), but the screenshot is read through a zone table (`Warp`, `zones_for`):
left-anchored content is read 0 (or the margin difference) from where the reference expects it, centred content half the
width difference, right-anchored content all of it, top, middle and bottom content their own height differences, and a
sheet's content follows the sheet's detected top edge. Sizes are never scaled, so a 48 pt control is 48 pt on every screen.

Found and fixed by running on an iPhone 17 (402 pt):
- The system's side margin is 16 pt below about 420 pt and 20 pt above. Our `Metrics.inset` was a constant 20, so the
  composer, dock, bubbles and sheets sat 4 pt in from the system's lists and bars. It now follows the screen
  (`Metrics.inset`, Design/Theme.swift).
- The pairing sheet (`.medium`) clipped its second setting row behind Connect on a shorter screen: it is now
  `.height(Metrics.pairingSheet)` (540) with `.large` as the second detent, and the Keep awake label stays on one line
  (`lineLimit(1)`, `minimumScaleFactor`) so its row matches the next.

Results (strict, light and dark, all 16 screens): 440 pt `0 failure(s)`, 402 pt `0 failure(s)`.
Not done: a 375 pt device and Dynamic Type xxLarge. A text size changes every row height, which the zone table cannot
follow; that needs the checker to find rows by scanning instead of by reference position.

Commands (screenshots come from `xcrun simctl io <udid> screenshot <dir>/NN-name-{light,dark}.png`, names at the top of the
tool; the iPhone 17 simulator is BFE54919-7259-4D74-8979-A843EE25AD15, the Pro Max 6BAFA582-DE6F-4A81-8766-A8549C18D206):
`python3 -I tooling/ios-align-check.py review <dir>` (run it from the repo, never from a folder with a `tokenize.py`).
`bun run check:ios` holds the token rules without a simulator.

## Seventh pass (the checker scans; 375 pt and Dynamic Type xxLarge)

`tooling/ios-align-check.py` no longer has a zone table or any coordinate of its own (the `Warp`, `zones_for`, `REF_*` and
`SHEET_TOP` tables are gone). It reads the width from the screenshot (side margin 20 pt from 420 pt up, 16 pt below; the centre is
half the width; 2x or 3x from the pixel width) and finds everything by scanning:
- a row is a run of pixel rows that holds ink (`bands`), a card or fill a run down a column (`card_runs`), a glass control a fill,
  or in light mode a thin rim, a near-ground interior and a thin rim (`objects`; the composer, the dock row, the choices, the Mac
  capsule, the attach menu, Welcome's buttons, the top buttons are all found from the screen's bottom or top edge this way);
- the transcript's rows are found from the composer's top and the bar's bottom, the sheets by scanning in from the screen's edges
  (`sheet_columns`, `sheet_top`), an icon by the blank that follows it (`MARK_GAP`), a card's content by the card's own edge.
Every assertion and its strictness is as before (1 screenshot px, no tolerance, no print-only check). Proof the rewrite reads the
same: the old and the new checker give the same 476 ok lines (counted for both) and `0 failure(s)` on the 440 shots (`review5`) and the 402 shots
(`review6-402`); on a deliberately broken build (the Deny circle 4 pt taller, `review8-broken-deny/`) it prints
`Deny height vs slide track height 52.00 vs 48.00`, `Deny width vs height`, `dock row height vs composer pill height`, 3 failures
(the first broken build only made the Deny frame taller and the circle stayed 48: 2 failures on the gaps).

Shot on the real build, all 16 screens in light and dark:

| Size | Screens | Result |
|---|---|---|
| 440 pt (iPhone 18 Pro Max), text Large | `review8-440` | `0 failure(s)`, 476 ok |
| 402 pt (iPhone 17), text Large | `review8-402` | `0 failure(s)`, 476 ok |
| 375 pt (iPhone 11 Pro simulator, 1125 x 2436), text Large | `review8-375` | `0 failure(s)`, 476 ok |
| 440 pt, Dynamic Type xxLarge (`xcrun simctl ui <udid> content_size extra-extra-large`) | `review8-440-xxl` | `0 failure(s)`, 476 ok |

Found by the 375 and xxLarge runs and fixed at the shared source (Design/Theme.swift, Conversation/ConversationView.swift):
- The working line (`LiveRowView`) was the one mark-and-text row on a plain centre alignment: its spinner sat 0.5 pt off the first
  letter at xxLarge. It is `HStack(alignment: .capCentre)` like every other row of a mark and text.
- The Keep awake toggle's optical lift under the label (`Metrics.toggleOptical`) was a fixed 3 pt; it follows the subtitle's text
  size (this edit was swept into the orb commit 4d04324a8, not this one) (`UIFontMetrics(forTextStyle: .footnote)`), so the toggle sits on the ink's centre at every size.
- The two mark-and-text rows of the transcript (`SenderRowView`, `QuietLine`) each drew their own icon; both use one `RowMark`
  (a symbol of `Metrics.markGlyph` in the one `Metrics.markSlot`). A symbol's ink sits a fixed fraction of its size off its box, so
  at xxLarge a scaled symbol drifted 0.5 to 1 pt from the capitals; a mark that keeps its size lands within a pixel at every text size.
  Trying the other way (the symbol's baseline on the text's cap centre) made the Automation icon 0.67 pt off at the default size.

Seen, not a failure: at 375 pt the pairing sheet's title wraps to two lines ("Connect to / Studio Mac?"); every assertion holds.
Not part of this pass: the Space orbs' new look (committed by another task while this ran): 01-spaces measured with that build
(`review8-440-orb-wip/`) fails the orb size and pitch checks because the orb now draws a glow past its mark box and animates; the
shots above for 01-spaces are from before it.

Note: the 15 screens are 16 files per mode (the list at the top of the tool). RowMark keeps its size on purpose: the scaled symbol failed at xxLarge, the baseline variant failed the Automation icon by 0.67 pt at the default size (measured on `review8-440`); the cost is that these small marks do not grow with the text.

## Eighth pass (current HEAD 98d7c4046 + orb work; every shot new, Reduce Motion on)

All 16 screens, light and dark, re-shot on the HEAD build at 440, 402, 375 and 440 xxLarge with Reduce Motion on (the orb draws a
still picture): `review9-440`, `review9-402`, `review9-375`, `review9-440-xxl`, strict, no tolerance added. Results: 440
`0 failure(s)` (476 ok), 402 `0 failure(s)` (470 ok), 375 `0 failure(s)` (470 ok), 440 xxLarge `0 failure(s)` (470 ok).
- Orbs: an orb draws a glow past its box and a caustic pattern inside it, so ink says nothing about its box. The checker reads the
  orb's layout box from a second shot of the same screen (`NN-name-{light,dark}-orbbox.png`) taken on a build with a magenta
  1 pt outline on `SpaceOrb`'s frame (patched in for those shots only, not committed); size 44, left edge, pitch, centre against the
  row's text and toggle are asserted on that box. Screens with orbs: 01, 06, 09, 15.
- The pairing sheet's Keep awake label now wraps at 402, 375 and xxLarge (the label no longer shrinks). That row and the rows after
  it are the system Form's (Label and Toggle centre on the row, later rows sit on fractions of a pixel): for them the checker
  asserts that the icon and the toggle share one centre, and does not assert the icon against the first line, the toggle against
  the text block or the list's top and bottom gap. This is a narrowing for wrapped rows, said here on purpose.
