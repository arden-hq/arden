import { useEffect, useState, type ReactElement } from "react";
import { statusWord } from "@/domain/status/statusWord";
import type { BrowserProcedureSummary } from "@arden-hq/protocol/browser-procedures";
import {
  fetchBrowserProcedure,
  listBrowserProcedures,
  setBrowserProcedureEnabled,
  setBrowserProceduresEnabled
} from "@/api/browser-procedures";
import { RefreshCw, Zap } from "@/components/icons";
import { Badge } from "@/components/ui/Badge";
import { CodeWell } from "@/components/ui/CodeWell";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { Empty } from "@/components/ui/EmptyState";
import { Fact, FactList } from "@/components/ui/FactList";
import { Button } from "@/components/ui/Button";
import { InlineError } from "@/components/ui/InlineError";
import { ListRow, ROW_LIST } from "@/components/ui/ListRow";
import { LoadingMark } from "@/components/domain/LoadingMark";
import { PageModal } from "@/components/ui/PageModal";
import { Card, Section, Stack } from "@/components/layout/Layout";
import { SwitchControl } from "@/components/ui/SwitchControl";
import { useCachedRead } from "@/hooks/useCachedRead";
import { useMutationState } from "@/hooks/useMutationState";
import { userErrorText } from "@/lib/format/userErrorText";
import { ICON } from "@/lib/theme/icons";
import { startVisiblePoll } from "@/lib/dom/visiblePoll";

const STATUS_WORDS = {
  candidate: "Not used yet",
  suspended: "Paused after a failure",
  disabled: "Disabled"
} satisfies Partial<Record<BrowserProcedureSummary["status"], string>>;
const procedureWord = (status: BrowserProcedureSummary["status"]) =>
  statusWord(status, STATUS_WORDS);

export function BrowserProcedures({ onClose }: { onClose: () => void }): ReactElement {
  const read = useCachedRead("browser-procedures", (_key, signal) => listBrowserProcedures(signal));
  const mutation = useMutationState();
  const [selectedId, setSelectedId] = useState<string>();
  const data = read.value;
  const refresh = read.refresh;

  useEffect(
    () => startVisiblePoll({ run: () => void refresh(), everyMs: 5_000, runNow: false }),
    [refresh]
  );

  return (
    <PageModal
      open
      onClose={onClose}
      size="lg"
      ariaLabel="Browser procedures"
      header={{
        title: "Browser procedures",
        meta: data?.procedures.length,
        actions: (
          <Button
            iconOnly
            title="Refresh browser procedures"
            disabled={read.loading}
            onClick={() => void refresh()}
          >
            <RefreshCw size={ICON.SM} aria-hidden />
          </Button>
        )
      }}
    >
      <EdgeScroll className="max-h-[70vh] min-h-[240px] overflow-y-auto px-5 py-4">
        {read.error !== null && (
          <InlineError onRetry={() => void refresh()}>{userErrorText(read.error)}</InlineError>
        )}
        {mutation.error !== null && <InlineError>{mutation.error}</InlineError>}
        {data === undefined && read.loading && (
          <LoadingMark shown block label="Loading procedures…" />
        )}
        {data !== undefined && (
          <div className="flex flex-col gap-4">
            <ListRow
              label="Learn and reuse browser steps automatically"
              detail="Arden learns from completed browser tasks and checks each procedure before reuse."
              wrap
              end={{
                kind: "switch",
                node: (
                  <SwitchControl
                    aria-label="Learn and reuse browser steps automatically"
                    checked={data.enabled}
                    disabled={mutation.busy || read.error !== null}
                    onChange={(enabled) =>
                      void mutation.run(async () => {
                        await setBrowserProceduresEnabled({ enabled });
                        await refresh();
                      })
                    }
                  />
                )
              }}
            />
            {!data.enabled && (
              <InlineError tone="muted">Automatic learning and reuse are off.</InlineError>
            )}
            {data.enabled && data.jobs.some((job) => job.status !== "failed") && (
              <InlineError tone="muted">Learning from completed browser tasks…</InlineError>
            )}
            {data.jobs
              .filter((job) => job.status === "failed")
              .map((job) => (
                <InlineError key={job.id}>
                  {job.error ?? "A browser procedure could not be learned."}
                </InlineError>
              ))}
            {data.procedures.length === 0 ? (
              <Empty icon={Zap}>
                Procedures appear here after Arden completes a browser task it can reuse.
              </Empty>
            ) : (
              <div className={ROW_LIST}>
                {data.procedures.map((procedure) => (
                  <ListRow
                    key={procedure.id}
                    as="button"
                    type="button"
                    density="tall"
                    label={procedure.name}
                    detail={procedure.origin}
                    tag={
                      procedureWord(procedure.status) === null ? undefined : (
                        <Badge>{procedureWord(procedure.status)}</Badge>
                      )
                    }
                    selected={procedure.id === selectedId}
                    quiet={procedure.status === "disabled"}
                    onClick={() =>
                      setSelectedId((current) =>
                        current === procedure.id ? undefined : procedure.id
                      )
                    }
                    open={procedure.id === selectedId}
                    lazy
                    panel={<ProcedureDetail procedure={procedure} />}
                    end={{
                      kind: "switch",
                      place: "beside",
                      node: (
                        <SwitchControl
                          aria-label={`Enable ${procedure.name}`}
                          checked={procedure.status !== "disabled"}
                          disabled={mutation.busy || read.error !== null}
                          onChange={(enabled) =>
                            void mutation.run(async () => {
                              await setBrowserProcedureEnabled({ id: procedure.id, enabled });
                              await refresh();
                            })
                          }
                        />
                      )
                    }}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </EdgeScroll>
    </PageModal>
  );
}

function ProcedureDetail({ procedure }: { procedure: BrowserProcedureSummary }): ReactElement {
  const read = useCachedRead(procedure.id, fetchBrowserProcedure, { epoch: procedure.updated_at });
  const detail = read.value;
  if (read.error !== null) {
    return (
      <InlineError onRetry={() => void read.refresh()}>{userErrorText(read.error)}</InlineError>
    );
  }
  if (detail === undefined) return <LoadingMark shown block label="Loading procedure…" />;
  return (
    <Section label={detail.name} meta={`Revision ${detail.revision}`} fold>
      <Card>
        <Stack gap="md">
          <p className="text-sm text-muted">{detail.description}</p>
          <FactList>
            <Fact label="Site">{detail.origin}</Fact>
            <Fact label="Browser profile">{detail.profile_ref}</Fact>
            {procedureWord(detail.status) !== null && (
              <Fact label="Status">{procedureWord(detail.status)}</Fact>
            )}
            <Fact label="Successful uses">{detail.success_count}</Fact>
            <Fact label="Failed uses">{detail.failure_count}</Fact>
            <Fact label="Recorded examples">{detail.evidence_count}</Fact>
            <Fact label="Applies when">{detail.applicability}</Fact>
            <Fact label="Result check">{detail.verification}</Fact>
          </FactList>
          <Section label="Inputs and outputs" fold={{ defaultOpen: false }}>
            <FactList kind="code">
              <Fact label="Inputs">{detail.input_contract}</Fact>
              <Fact label="Outputs">{detail.output_contract}</Fact>
            </FactList>
          </Section>
          <Section label="Procedure code" fold={{ defaultOpen: false }}>
            <CodeWell className="max-h-80">{detail.code}</CodeWell>
          </Section>
        </Stack>
      </Card>
    </Section>
  );
}
