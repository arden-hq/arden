import { Text } from "@/components/layout/Text";
import { ListRow } from "@/components/ui/ListRow";
import { Toolbar } from "@/components/ui/Toolbar";
import {
  contextParts,
  type ContextExperimentReport,
  type ContextRun,
  type ContextSelection
} from "@arden-hq/protocol/context";
import { setContextSelection } from "@/api/contextExperiments";
import { Section, Stack } from "@/components/layout/Layout";
import { Disclosure } from "@/components/ui/Disclosure";
import { Checkbox } from "@/components/ui/Checkbox";
import { Fact, FactList } from "@/components/ui/FactList";
import { InlineError } from "@/components/ui/InlineError";
import { Button } from "@/components/ui/Button";
import { formatDurationFine } from "@arden-hq/std/time";
import { useMutationState } from "@/hooks/useMutationState";

import { STREAM_MARK, type ProviderModelPhaseTiming } from "@arden-hq/protocol/daemon";
import { CONTEXT_STAGE_OUTCOME, MODEL_PHASE_TIMING_PHASE } from "@/lib/protocolValues/context";

export function ContextControls({
  report,
  onSaved
}: {
  report: ContextExperimentReport;
  onSaved: () => Promise<boolean>;
}): React.JSX.Element {
  const { busy: pending, error, run } = useMutationState();
  const save = async (selection: ContextSelection) => {
    if (pending) return;
    await run(async () => {
      await setContextSelection(report.sessionId, selection);
      await onSaved();
    });
  };
  return (
    <Section label="Context" meta="This chat" variant="plain">
      <Stack>
        <Text size="meta" tone="soft">
          Optional preparation for the next turn
        </Text>
        <Stack gap="xs">
          {contextParts.map((part) => (
            <ListRow
              key={part.key}
              as="label"
              hang
              wrap
              label={part.label}
              end={{
                kind: "switch",
                node: (
                  <Checkbox
                    aria-label={part.label}
                    checked={report.selection[part.key]}
                    disabled={pending}
                    onChange={(value) => void save({ ...report.selection, [part.key]: value })}
                  />
                )
              }}
            />
          ))}
        </Stack>
        <Toolbar align="text" label="Context actions">
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() =>
              void save({
                memory: false,
                space: false,
                threads: false,
                answers: false,
                skills: false,
                cliTools: false
              })
            }
          >
            Skip optional preparation
          </Button>
        </Toolbar>
        <Text size="meta" tone="soft">
          History, permissions and task instructions stay. Choices reset when the server restarts.
        </Text>
        {error && <InlineError>{error}</InlineError>}
      </Stack>
    </Section>
  );
}

export function ContextTiming({ run }: { run: ContextRun | undefined }): React.JSX.Element {
  if (!run)
    return (
      <Text size="meta" tone="soft">
        No live timings retained for this run.
      </Text>
    );
  const samples = [...new Set(run.phases.map((phase) => phase.sampleId))];
  return (
    <Stack>
      {samples.map((id, index) => {
        const phases = run.phases.filter((phase) => phase.sampleId === id);
        const provider = phases.find(
          (phase): phase is ProviderModelPhaseTiming =>
            phase.phase === MODEL_PHASE_TIMING_PHASE.provider
        );
        const preparation = phases.find(
          (phase) => phase.phase === MODEL_PHASE_TIMING_PHASE.preparation
        );
        return (
          <Section
            key={id}
            label={`Request ${index + 1}`}
            variant="plain"
            foot="First text is part of provider total."
          >
            <FactList layout="spread">
              <Fact label="Preparation">
                {preparation ? formatDurationFine(preparation.durationMs) : "Pending"}
              </Fact>
              <Fact label="Provider → text">
                {provider?.firstText.kind === STREAM_MARK.seen
                  ? formatDurationFine(provider.firstText.ms)
                  : "No text measured"}
              </Fact>
              <Fact label="Provider total">
                {provider ? formatDurationFine(provider.durationMs) : "Pending"}
              </Fact>
            </FactList>
            <Disclosure label="All phases">
              <FactList>
                {phases.map((phase, i) => (
                  <Fact key={i} label={phase.phase}>
                    {formatDurationFine(phase.durationMs)}, {phase.outcome}
                  </Fact>
                ))}
              </FactList>
            </Disclosure>
          </Section>
        );
      })}
      <Disclosure label="Context used + lookup times">
        <FactList>
          {contextParts.map((part) => {
            const stages = run.stages.filter((stage) => stage.part === part.key);
            const duration = stages.reduce((sum, stage) => sum + stage.durationMs, 0);
            let value = "Off";
            if (run.selection[part.key]) {
              value = stages.length === 0 ? "Pending" : formatDurationFine(duration);
              if (stages.some((stage) => stage.outcome === CONTEXT_STAGE_OUTCOME.failed))
                value += ", failed";
            }
            return (
              <Fact key={part.key} label={part.label}>
                {value}
              </Fact>
            );
          })}
        </FactList>
        <Text size="meta" tone="soft">
          Lookup times accumulate across preparations, including empty results and recovery
          fallbacks. Enabled does not guarantee context was found. Compaction is inside preparation.
          Provider time includes network, reasoning and generation; it is not screen latency.
          Timings appear when each phase ends.
        </Text>
      </Disclosure>
    </Stack>
  );
}
