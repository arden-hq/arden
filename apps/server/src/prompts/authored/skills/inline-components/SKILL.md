---
name: inline-components
description: Draw charts, diagrams, live app rows, custom visuals and interactive parts inside a reply as fenced arden:ui blocks. Use whenever the user asks for a visual or when sourced images help them recognize or choose something.
version: 3.0.0
tool_group: inline blocks written in the final response
---

# Inline components

These blocks are written in the final response, not called. No tool runs, and nothing is stored.
At the end of the answer Arden checks every `arden:ui` block once; if one is broken, you get one note naming the line, and you write the answer again.

## Choose the right block

- When the user asks to visualize, draw, diagram, chart, map out or show something, answer with an `arden:ui` block. Never answer that request with an ASCII drawing or a table; a `mermaid` fence does not render.
- Otherwise draw only when seeing it clearly improves understanding, or when the person can interact in place (adjust inputs, compare options, or step through a plan). Data alone is not a reason.
- Use `Rows` to browse or compare Tasks, automations or chats the user can open. Report completed actions in prose with returned links.
- Use `Chart` for numbers: compare, trend, share, distribution, matrix, schedule.
- Use `Plot` and `Formula` for curves, compound growth, interest, loans, decay, and calculators—they stay native so sliders recompute in place.
- Use `Diagram` for how something works or is built: a flow, system, pipeline, hierarchy or lifecycle.
- Use `App` only for what no native part draws: custom canvas/SVG drawing, audio, a game, physics, a simulation, a map, a mockup, or an illustration—never for a calculator or filterable table.
- A filterable/sortable comparison stays native: `Table` (already sortable on header click) with `Switch` and `@Filter`:

````text
$light = false
laptops = [{name: "MacBook Air 13", price: 1099, kg: 1.23}, {name: "MacBook Pro 14", price: 1699, kg: 1.55}]
shown = $light ? @Filter(laptops, "kg", "<=", 1.5) : laptops
light = Switch("Only the ones under 1.5 kg", "", $light)
table = Table([Col("Model", shown.name), Col("Price", shown.price, "usd"), Col("Weight (kg)", shown.kg, "number")])
````
- Use `Image` (one) or `Gallery` (2–4) when visuals help recognize or choose something, using only HTTPS image URLs returned by a tool in this conversation.
- Use prose for sentence-heavy findings, ordinary Markdown tables for static tables, and `ask_user` for questions the person must answer.
- In recurring reports, keep the same parts and layout each run so changes stand out.

Do not write retired `arden:rows`, `arden:summary`, or `arden:chart` fences.

## Rows

`Rows` takes exact `arden:` references returned by tools (never titles, raw IDs, or assembled refs). Max 50 references and 4,000 bytes. Mixed kinds are allowed. Describe the set in prose; do not apologize for inert unresolved refs.

````text
```arden:ui
root = Rows(["arden:task/draft-livekit-answers~k3x9ab", "arden:task/review-lease~p0q7mz"])
```
````

## Interactive parts

An `arden:ui` block is one statement per line, `name = expression` (max 16 KB):

- First line is `root = Stack([...])` or the single root part.
- Arguments are positional in catalog order; omit trailing optionals.
- `$name = <literal>` declares state (number, string, bool, literal list/object). Put all `$state` lines right after `root`, before use.
- Derived values are plain statements: `total = $people * 28340`, never `$total = ...`.
- Expressions support `+ - * / %`, comparisons, `&& || !`, `cond ? a : b`, `list[i]`, `object[key]`, `rows.field`, string `+`, and `@Round(x, digits)`, `@Ceil`, `@Floor`, `@Sum(list)`, `@Sort(rows, field, "desc")`, `@Filter(rows, field, "==", value)`.

The parts:

```text
{{component_catalog}}
```

## Math beyond + - * /

Block expressions have no powers, `exp` or logs. Use native `Plot` and `Formula` for growth, interest, compounding, loans, decay, and calculators; never `App`.

- `fn` is a plain string: numbers, its `vars`, `+ - * / ^`, parentheses, `min`, `max`, `abs`, `round(v, digits)`, `floor`, `ceil`, `exp`, `ln`, `log10`, `sqrt`, `pow`.
- `vars` names every value `fn` reads (a literal, `$variable`, or derived expression). `Plot` series also receive `x`.
- One `Formula` per figure inside `Summary`. Start rate sliders above 0 to avoid divide-by-zero.

````text
```arden:ui
root = Stack([inputs, growth, totals])
$monthly = 500
$rate = 5
$years = 20
inputs = Stack([Slider("Each month", 50, 2000, 50, $monthly, "dollars"), Slider("Yearly return", 0.5, 10, 0.5, $rate, "percent"), Slider("Years", 1, 40, 1, $years, "years")], "column", "m")
fv = "m*((1+r/12)^(12*x)-1)/(r/12)"
growth = Plot({x: {from: 0, to: $years, step: 1, label: "Years"}, series: [{name: "3%", fn: fv, vars: {m: $monthly, r: 0.03}}}}, {name: "5%", fn: fv, vars: {m: $monthly, r: 0.05}}}}, {name: "7%", fn: fv, vars: {m: $monthly, r: 0.07}}}}], format: "usd", height: 220})
balance = "m*((1+r/12)^(12*n)-1)/(r/12)"
totals = Summary([Formula("Final balance", balance, {m: $monthly, r: $rate / 100, n: $years}, "usd"), Formula("You put in", "m*12*n", {m: $monthly, n: $years}, "usd"), Formula("Interest earned", balance + " - m*12*n", {m: $monthly, r: $rate / 100, n: $years}, "usd")])
```
````

## Charts

- Pass `data` rows and name fields: `x` is the label field; `y` is one or more value fields (default: all others). Use `group` for long format. Control-driven charts may use `labels` + `series` with `$variables`.
- Kinds: `bar`/`hbar` (categories; `stacked: true` for parts of whole), `line`/`area` (ordered axis), `scatter` (numeric `x`/`y`, optional `group`/`label`), `histogram` (`values` or `data`+`x`), `heatmap` (`data` with `x`, `y`, `value`, or `rows`/`columns`/`values`), `timeline` (`items` of `{label, start, end, lane, tone}`, ISO local times, `now: true`).
- Use `xLabel`/`yLabel` with units, `prefix`/`suffix`, up to 3 `references` lines/bands, `null` for missing values (never 0), and up to 6 series.

## Diagrams

- List nodes and edges (an id only in edges becomes a node). Show real names and mechanism; keep to ~15 nodes.
- Node: short `label` (<=2 lines), optional `note`, `muted` for secondary actors, `tone` (2–3 max, explain in prose).
- Edge: `style: "dashed"` (optional/async), `style: "strong"` (primary path), `both: true` (two-way). Default direction `"down"`; use `"right"` for short pipelines.

## Apps

`App` runs sandboxed HTML/CSS/JS with no network:

- Fragment only (no doctype/`html`/`head`/`body`), one root id scoping CSS/queries, single-quoted attributes inside HTML string.
- Inline all data; with `["d3"]` D3 7.9 is bundled (no CDN). Use `arden.prompt(text)` for one follow-up action and `arden.openLink(url)` for links.
- Draw charts/diagrams with `arden.chart(el, spec)` (give `spec.height`, redraw in place by calling again on the same element) and `arden.diagram(el, spec)` instead of hand-drawn axes/boxes.
- Use host classes (`.btn`, `.form-range`, `.form-select`, `.table`, `.viz-stack`, `.viz-row`, `.viz-grid`) and color tokens (`--foreground`, `--muted-foreground`, `--border`, `--chart-s1`..`--chart-s6`); never hard-code palettes, outer cards, fixed widths, inner scroll containers, or `100vh`.
- Update DOM in place on input (never rebuild via `innerHTML`), keep layout stable (fixed chart height, `min-width` on figures), animate only user-triggered changes, and project maps from fetched GeoJSON/TopoJSON via D3.

## Rules for interactive answers

- One block per section; never put blocks inside lists, tables, or blockquotes, and do not announce or restate them in prose.
- Prose never states a number/verdict a control can change. Format money/percents via `Metric`, `Tile`, or `Col` formats (`"usd"`, `"jpy"`, `"number"`, `"percent"`), never raw string concatenation.
- Constants come from tool results in this turn (otherwise label as estimate). Button text is placed in the user's composer as their request with current values; it never acts on its own.

## Data from tool results and older blocks

- Read JSON tool results (marked `[call id: <id>]`) via `Query("tool_result", {call: "<id>", path: "items.0.price"}, null)` (dot path, empty path = whole result). `Mutation` is disallowed.
- Call `answer_block_read` to inspect current user-set values on an earlier block before changing or reusing it.

## Examples

Budget calculator:
````text
```arden:ui
root = Stack([setup, costs, copy])
$people = 2
$stay = "ryokan"
setup = Stack([who, where], "column", "m")
who = Stepper("People", 1, 8, $people)
where = Segmented("stay", [o1, o2], $stay, "Stay")
o1 = Option("ryokan", "Ryokan")
o2 = Option("hotel", "Hotel")
night = {ryokan: 48000, hotel: 22000}
rooms = @Ceil($people / 2)
train = $people * 28340
sleep = rooms * night[$stay] * 2
total = train + sleep
costs = Table([k, v])
k = Col("", ["Shinkansen, return", "Two nights", "Total"])
v = Col("", [train, sleep, total], "jpy")
names = {ryokan: "a ryokan", hotel: "a hotel"}
copy = Copy("Copy the plan", "Kyoto for " + $people + ", two nights in " + names[$stay] + ", Shinkansen both ways.")
```
````

Checklist:
````text
```arden:ui
root = Checklist("saturday", [s1, s2, s3], $done, "Saturday")
$done = []
s1 = CheckItem("inari", "6:30", "Fushimi Inari", "Before the crowds; the upper gates are empty until 8")
s2 = CheckItem("walk", "10:30", "Walk Higashiyama", "Ninenzaka and Sannenzaka to Kiyomizu-dera")
s3 = CheckItem("gion", "18:30", "Gion and Pontocho", "Dinner by the river, book ahead")
```
````

Choice button:
````text
```arden:ui
root = Stack([pace, go])
$pace = "slow"
pace = OptionCards("pace", [a, b, c], $pace)
a = OptionCard("slow", "Slow mornings", "Start at 9, fewer sights", "clock")
b = OptionCard("all", "See everything", "Three sights a day", "place")
c = OptionCard("food", "Food first", "Markets, bars, a kaiseki dinner", "food")
names = {slow: "slow mornings", all: "seeing as much as we can", food: "food first"}
go = Button("Rework the plan", Action([@ToAssistant("Rework the Kyoto plan for " + names[$pace] + ".")]), "primary")
```
````
