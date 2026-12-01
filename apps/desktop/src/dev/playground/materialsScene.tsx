import { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  MoreHorizontal,
  Plus,
  Search
} from "@/components/icons";
import { CORNER } from "@/components/layout/corners";
import { Card, Section } from "@/components/layout/Layout";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { Input } from "@/components/ui/Input";
import { Kbd } from "@/components/ui/Kbd";
import { ListRow, ROW_LIST_HAIRLINES } from "@/components/ui/ListRow";
import { ICON } from "@/lib/theme/icons";
import type { PlaygroundScene } from "./scenes";

const NOOP = () => undefined;

function SurfacesAndShadowsFrame(): React.JSX.Element {
  return (
    <div className="grid gap-4" style={{ width: 420 }}>
      <div className="grid grid-cols-3 gap-2.5">
        <div className="p-3 rounded-card bg-sunken border border-line">
          <div className="text-label font-medium text-ink">Sunken</div>
          <div className="text-metadata text-muted">--sunken</div>
        </div>
        <div className="p-3 rounded-card bg-paper border border-line">
          <div className="text-label font-medium text-ink">Paper</div>
          <div className="text-metadata text-muted">--paper</div>
        </div>
        <div className="p-3 rounded-card bg-panel-soft border border-line">
          <div className="text-label font-medium text-ink">Soft</div>
          <div className="text-metadata text-muted">--panel-soft</div>
        </div>
      </div>

      <div className="grid gap-3">
        <div className="surface-sidebar p-3.5" {...CORNER.shell}>
          <div className="flex items-center justify-between">
            <span className="text-label font-medium text-ink">Sidebar</span>
            <span className="text-metadata text-muted">--panel · --shadow-2</span>
          </div>
          <div className="mt-2.5 grid gap-1">
            <ListRow
              density="compact"
              selected
              label="Selected item"
              end={{ kind: "value", node: "2" }}
              onClick={NOOP}
            />
            <ListRow
              density="compact"
              label="Resting item"
              end={{ kind: "value", node: "1m" }}
              onClick={NOOP}
            />
          </div>
        </div>

        <div className="surface-panel p-3.5" {...CORNER.shell}>
          <div className="flex items-center justify-between mb-2.5">
            <span className="text-label font-medium text-ink">Panel</span>
            <span className="text-metadata text-muted">--card · --shadow-3</span>
          </div>
          <Card>
            <div className="px-3 py-2.5 text-label text-ink-soft">
              Nested Card inside Panel (<span className="text-muted">--group-fill</span>)
            </div>
          </Card>
        </div>

        <div className="surface-peek p-3.5" {...CORNER.shell}>
          <div className="flex items-center justify-between">
            <span className="text-label font-medium text-ink">Peek</span>
            <span className="text-metadata text-muted">--floating · --shadow-5</span>
          </div>
        </div>

        <div className="surface-sheet p-3.5" {...CORNER.shell}>
          <div className="flex items-center justify-between">
            <span className="text-label font-medium text-ink">Sheet / Dialog</span>
            <span className="text-metadata text-muted">--sheet · --shadow-sheet</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function BordersAndControlsFrame(): React.JSX.Element {
  const [query, setQuery] = useState("search index");

  return (
    <div className="grid gap-4" style={{ width: 420 }}>
      <Section label="Buttons">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="primary">
            Primary
          </Button>
          <Button size="sm" variant="secondary">
            Secondary
          </Button>
          <Button size="sm" variant="outline">
            Outline
          </Button>
          <Button size="sm" variant="ghost">
            Ghost
          </Button>
          <Button size="sm" variant="danger">
            Danger
          </Button>
          <span className="arden-icon-row">
            <Button iconOnly size="sm" variant="secondary" aria-label="Add">
              <Plus size={ICON.SM} />
            </Button>
            <Button iconOnly size="sm" variant="ghost" aria-label="More">
              <MoreHorizontal size={ICON.SM} />
            </Button>
          </span>
        </div>
      </Section>

      <Section label="Fields">
        <div className="grid gap-2">
          <Input
            size="sm"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            slotStart={<Search size={ICON.SM} />}
            slotEnd={<Kbd keys={["⌘", "K"]} />}
          />
          <Input size="sm" placeholder="Placeholder field…" />
        </div>
      </Section>

      <Section label="Hairlines & Rows">
        <div className="surface-panel p-1.5" {...CORNER.shell}>
          <div className={ROW_LIST_HAIRLINES}>
            <ListRow
              density="compact"
              label="Line hairline between rows"
              end={{ kind: "value", node: "--line" }}
              onClick={NOOP}
            />
            <ListRow
              density="compact"
              selected
              label="Selected row state"
              end={{ kind: "chevron", node: <ChevronRight size={ICON.SM} aria-hidden /> }}
              onClick={NOOP}
            />
            <ListRow
              density="compact"
              label="Secondary row"
              end={{ kind: "value", node: "14 items" }}
              onClick={NOOP}
            />
          </div>
        </div>
      </Section>

      <Section label="Callouts & Bubbles">
        <div className="grid gap-2">
          <Callout tone="neutral" icon={AlertCircle} title="Neutral border & fill">
            Uses --panel-soft and --line.
          </Callout>
          <Callout tone="ok" icon={CheckCircle2}>
            Success callout with --success-bg and --success-line.
          </Callout>
          <div className="flex flex-col gap-2 pt-1">
            <div
              className="board-user__bubble self-end px-3.5 py-2 text-label text-ink"
              style={{ borderRadius: "var(--r-shell)" }}
            >
              User bubble (--shadow-3)
            </div>
            <div
              className="board-assistant__bubble self-start px-3.5 py-2 text-label text-ink"
              style={{ borderRadius: "var(--r-shell)" }}
            >
              Assistant bubble (--sunken / --panel-soft)
            </div>
          </div>
        </div>
      </Section>
    </div>
  );
}

export const MATERIALS_SCENE: PlaygroundScene = {
  id: "materials",
  label: "Surfaces & Shadows",
  frames: [
    {
      id: "surfaces",
      label: "Surfaces & Shadows",
      caption: "Real Arden surface ramp and shadow elevations",
      render: () => <SurfacesAndShadowsFrame />
    },
    {
      id: "controls",
      label: "Borders & Controls",
      caption: "Real buttons, fields, hairlines, callouts, bubbles",
      render: () => <BordersAndControlsFrame />
    }
  ]
};
