import { useMutationState } from "@/hooks/useMutationState";
import { useState } from "react";
import { useMirror } from "@/lib/react/useMirror";
import {
  MARK_COLOUR_CHOICE,
  SPACE_CHANGE,
  SPACE_EXPECTED,
  SPACE_MARK,
  SPACE_MARK_COLOUR,
  SPACE_MARK_MEDIUM,
  type SpaceMarkColour,
  type SpaceMark as SpaceMarkValue,
  type SpaceMarkLook,
  type SpaceMarkMedium
} from "@arden-hq/protocol/spaces";
import type { SpaceSummary } from "@/api/spaces";
import { updateSpaceSettings } from "@/actions/spaces/detail";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { Section, Stack } from "@/components/layout/Layout";
import { EndedSlider } from "@/components/layout/EndedSlider";
import { NamePlate } from "@/components/layout/NamePlate";
import { Button } from "@/components/ui/Button";
import { CardFoot } from "@/components/ui/CardParts";
import { Slider } from "@/components/ui/Slider";
import { Swatches, type SwatchOption } from "@/components/ui/Swatches";
import { createTabs } from "@/components/ui/Tabs";
import type { SpaceMarkState } from "@/components/domain/space-mark/causticRenderer";
import { SPACE_ROW_MARK_SIZE, SpaceMark } from "@/components/domain/space-mark/SpaceMark";
import { defaultLook, sameLook } from "@/components/domain/space-mark/spaceLook";
import { colourPair, type Rgb } from "@/components/domain/space-mark/spacePalette";
import { useSpaceLook } from "@/components/domain/space-mark/spaceStates";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { showNotice } from "@/lib/toast/toast";
import { SLIDER_UNIT } from "@/components/ui/sliderGeometry";

const PREVIEW_MARK_SIZE = 112;

type PreviewState = Extract<SpaceMarkState, "idle" | "working" | "blocked" | "asking">;
const { Tabs: PreviewTabs, Tab: PreviewTab } = createTabs<PreviewState>();
const { Tabs: MediumTabs, Tab: MediumTab } = createTabs<SpaceMarkMedium>();

const COLOUR_NAMES: Record<SpaceMarkColour, string> = {
  peach: "Peach",
  butter: "Butter",
  mint: "Mint",
  aqua: "Aqua",
  sky: "Sky",
  lavender: "Lavender",
  orchid: "Orchid",
  mono: "Mono"
};

const AUTO = "auto";
const fill = (colour: SpaceMarkColour) => {
  const pair = colourPair(colour);
  return `light-dark(${css(pair.light)}, ${css(pair.dark)})`;
};
const SPACE_MARK_COLOURS: readonly SpaceMarkColour[] = Object.values(SPACE_MARK_COLOUR);
const SPACE_MARK_MEDIA: readonly SpaceMarkMedium[] = Object.values(SPACE_MARK_MEDIUM);

const COLOUR_SWATCHES: readonly SwatchOption<SpaceMarkColour | typeof AUTO>[] = [
  {
    value: AUTO,
    name: "Auto",
    fill: `conic-gradient(${SPACE_MARK_COLOURS.slice(0, 7).map(fill).join(", ")}, ${fill("peach")})`
  },
  ...SPACE_MARK_COLOURS.map((colour) => ({
    value: colour,
    name: COLOUR_NAMES[colour],
    fill: fill(colour)
  }))
];

const MEDIUM_NAMES: Record<SpaceMarkMedium, string> = { pool: "Pool", swell: "Swell" };

type Lens = "zoom" | "aberration" | "focus";
const LENSES: readonly {
  readonly key: Lens;
  readonly name: string;
  readonly ends: readonly [string, string];
}[] = [
  { key: "zoom", name: "Zoom", ends: ["In", "Out"] },
  { key: "aberration", name: "Aberration", ends: ["Clean", "Prism"] },
  { key: "focus", name: "Focus", ends: ["Haze", "Hairline"] }
];

export function SpaceLookPicker({
  space,
  anchor,
  onClose
}: {
  readonly space: SpaceSummary;
  readonly anchor: HTMLElement;
  readonly onClose: () => void;
}): React.JSX.Element | null {
  const saved = useSpaceLook(space.key);
  const [draft, setDraft] = useState(saved);
  const [preview, setPreview] = useState<PreviewState>("idle");
  const { busy: saving, run } = useMutationState();
  const [closing, setClosing] = useState(false);
  const busy = saving || closing;
  const changed = !sameLook(draft, saved);
  const attached = anchor.isConnected;
  useMirror(
    attached,
    (on) => {
      if (!on) onClose();
    },
    { restartOn: [onClose] }
  );
  const edit = (patch: Partial<SpaceMarkLook>) => setDraft((look) => ({ ...look, ...patch }));
  const save = async () => {
    const mark: SpaceMarkValue = sameLook(draft, defaultLook(space.kind))
      ? { kind: SPACE_MARK.automatic }
      : { kind: SPACE_MARK.set, look: draft };
    await run(
      async () => {
        await updateSpaceSettings(space.key, {
          expected: { kind: SPACE_EXPECTED.latest },
          changes: [{ kind: SPACE_CHANGE.mark, mark }]
        });
        setClosing(true);
        onClose();
      },
      {
        describe: (error) => reportActionFailure("Space orb: save", error),
        onError: (detail) =>
          showNotice(
            {
              title: "Couldn’t save the orb",
              detail,
              status: { word: "failed", tone: "danger" }
            },
            `space-look-fail:${space.key}`
          )
      }
    );
  };
  if (!attached) return null;
  return (
    <AnchoredPopover
      open
      onClose={onClose}
      anchor={anchor.getBoundingClientRect()}
      side="inline"
      size="md"
      dialog
      ariaLabel={`${space.title} orb`}
      cap="min(40rem, calc(100vh - 24px))"
    >
      <Stack
        as="form"
        id="space-look-form"
        gap="md"
        onSubmit={(event) => {
          event.preventDefault();
          if (changed && !busy) void save();
        }}
      >
        <Stack row nowrap gap="md">
          <SpaceMark spaceKey={space.key} state={preview} size={PREVIEW_MARK_SIZE} look={draft} />
          <NamePlate
            lead={
              <SpaceMark
                spaceKey={space.key}
                state={preview}
                size={SPACE_ROW_MARK_SIZE}
                look={draft}
              />
            }
          >
            {space.title}
          </NamePlate>
        </Stack>
        <section aria-label="Preview">
          <PreviewTabs variant="pill" label="Preview" value={preview} onChange={setPreview}>
            <PreviewTab value="idle">Idle</PreviewTab>
            <PreviewTab value="working">Working</PreviewTab>
            <PreviewTab value="blocked">Blocked</PreviewTab>
            <PreviewTab value="asking">Asking</PreviewTab>
          </PreviewTabs>
        </section>
        <Section label="Colour" variant="compact-picker">
          <Swatches
            size="compact"
            label="Colour"
            appearance="outlined"
            value={draft.colour.kind === MARK_COLOUR_CHOICE.chosen ? draft.colour.colour : AUTO}
            options={COLOUR_SWATCHES}
            onChange={(colour) =>
              edit({
                colour:
                  colour === AUTO
                    ? { kind: MARK_COLOUR_CHOICE.automatic }
                    : { kind: MARK_COLOUR_CHOICE.chosen, colour }
              })
            }
          />
        </Section>
        <Section label="Medium" variant="compact-picker">
          <MediumTabs
            variant="segmented"
            size="md"
            fill
            label="Medium"
            value={draft.medium}
            onChange={(medium) => edit({ medium })}
          >
            {SPACE_MARK_MEDIA.map((medium) => (
              <MediumTab key={medium} value={medium}>
                {MEDIUM_NAMES[medium]}
              </MediumTab>
            ))}
          </MediumTabs>
        </Section>
        {LENSES.map((lens) => (
          <Section key={lens.key} label={lens.name} variant="compact-picker">
            <EndedSlider ends={lens.ends}>
              <Slider
                label={lens.name}
                min={0}
                max={100}
                unit={SLIDER_UNIT.percent}
                readout="caller"
                value={Math.round(draft[lens.key] * 100)}
                onChange={(value) => edit({ [lens.key]: value / 100 })}
                onPreview={(value) => edit({ [lens.key]: value / 100 })}
              />
            </EndedSlider>
          </Section>
        ))}
        <CardFoot
          lifted
          end={
            <Button variant="primary" size="sm" type="submit" disabled={!changed} busy={busy}>
              Save orb
            </Button>
          }
        >
          <Button variant="secondary" size="sm" onClick={() => setDraft(defaultLook(space.kind))}>
            Use default
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setDraft(randomLook())}>
            Randomize
          </Button>
        </CardFoot>
      </Stack>
    </AnchoredPopover>
  );
}

const pick = <T,>(values: readonly T[], fallback: T): T =>
  values[Math.floor(Math.random() * values.length)] ?? fallback;
const between = (from: number, to: number) =>
  Math.round((from + Math.random() * (to - from)) * 100) / 100;

function randomLook(): SpaceMarkLook {
  return {
    colour: {
      kind: MARK_COLOUR_CHOICE.chosen,
      colour: pick(SPACE_MARK_COLOURS, SPACE_MARK_COLOUR.mono)
    },
    medium: pick(SPACE_MARK_MEDIA, SPACE_MARK_MEDIUM.pool),
    zoom: between(0.15, 0.9),
    aberration: between(0, 0.85),
    focus: between(0.15, 0.9)
  };
}

function css([r, g, b]: Rgb): string {
  return `color(srgb ${Math.round(r * 255) / 255} ${Math.round(g * 255) / 255} ${Math.round(b * 255) / 255})`;
}
