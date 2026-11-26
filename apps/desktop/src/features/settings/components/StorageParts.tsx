import { DataCell, DataLine, DataTable } from "@/components/layout/DataTable";
import { Text } from "@/components/layout/Text";
import { SettingsRows } from "@/components/layout/SettingsRows";
import {
  STORAGE_LIMIT,
  type StorageCategory,
  type StorageCleanupPlan,
  type StorageOverview
} from "@arden-hq/protocol/storage";
import { SegmentedMeter } from "@/components/ui/Meter";
import { useBackfillLine } from "./useBackfillLine";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import {
  SettingsDataRow,
  SettingsSettingRow,
  SettingsSkeleton
} from "@/features/settings/components/SettingsPage";
import { ChartKey } from "@/components/ui/charts/ChartSwatch";
import { seriesColor } from "@/components/ui/charts/series";
import { StatusMark } from "@/components/ui/StatusMark";
import { formatBytes } from "@arden-hq/std/count";
import { CardBlock } from "@/components/layout/Layout";
import { actionLine } from "@/features/settings/lib/storageUsage";

const STORAGE_COLUMNS = [
  { label: "What", kind: "text" },
  { label: "", kind: "text" },
  { label: "Size", kind: "number" },
  { label: "Share", kind: "number" },
  { label: "", kind: "action" }
] as const;

export function CleanupPlan({
  plan,
  busy,
  cleaning,
  onCancel,
  onDelete
}: {
  plan: StorageCleanupPlan;
  busy: boolean;
  cleaning: boolean;
  onCancel: () => void;
  onDelete: () => void;
}): React.JSX.Element {
  const count = plan.actions.length;
  const chats = `${count} ${count === 1 ? "chat" : "chats"}`;
  const blockers = plan.blockers.join(" ");
  return (
    <>
      {plan.actions.map((action) => (
        <SettingsDataRow
          key={`${action.kind}:${action.resourceId}`}
          columns="skill"
          title={action.name}
          sub={actionLine(action)}
        />
      ))}
      <SettingsSettingRow
        title=""
        detail={
          count === 0
            ? `Nothing matches your cleanup rules.${blockers ? ` ${blockers}` : ""}`
            : `These chats match your rules.${blockers ? ` ${blockers}` : ""}`
        }
        control={
          <>
            <Button variant="quiet" disabled={cleaning} onClick={onCancel}>
              Cancel
            </Button>
            {count > 0 && (
              <ConfirmAction
                label={`Delete ${chats} for good`}
                description="Also removes each chat’s instruction, permission and decision history. This can’t be undone."
                confirmLabel="Delete chats"
                triggerVariant="secondary"
                triggerSize="md"
                disabled={busy}
                busy={cleaning}
                onConfirm={onDelete}
              >
                {cleaning ? "Deleting…" : `Delete ${chats}`}
              </ConfirmAction>
            )}
          </>
        }
      />
    </>
  );
}

export function SpaceUsed({
  overview,
  categories,
  stale,
  action
}: {
  overview: StorageOverview | undefined;
  categories: ReadonlyArray<StorageCategory>;
  stale: boolean;
  action: (id: StorageCategory["id"]) => React.ReactNode;
}): React.JSX.Element {
  const backfill = useBackfillLine();
  if (overview === undefined) {
    return (
      <SettingsRows>
        <CardBlock kind="summary">
          <SettingsSkeleton width={90} />
        </CardBlock>
        <CardBlock kind="meter">
          <SegmentedMeter segments={[]} loading />
        </CardBlock>
        <DataTable ruled label="Storage by kind" columns={STORAGE_COLUMNS}>
          {[0, 1, 2, 3].map((index) => (
            <DataLine key={index}>
              <DataCell>
                <SettingsSkeleton width={110} />
              </DataCell>
              <DataCell>
                <SettingsSkeleton width={90} />
              </DataCell>
              <DataCell kind="number">
                <SettingsSkeleton width={48} />
              </DataCell>
              <DataCell kind="number" />
              <DataCell kind="action" />
            </DataLine>
          ))}
        </DataTable>
      </SettingsRows>
    );
  }
  const status = overview.status;
  const total = status.totalBytes;
  const present = categories.filter((category) => category.totalBytes > 0);
  const share = (bytes: number): string =>
    total === 0 ? "0%" : `${Math.round((bytes / total) * 100)}%`;
  return (
    <SettingsRows>
      <CardBlock kind="summary">
        <Text as="span" size="figure" tone="ink">
          {formatBytes(total)}
        </Text>
        {backfill !== undefined && (
          <StatusMark kind="word" live>
            {backfill}
          </StatusMark>
        )}
        {status.budget.kind === STORAGE_LIMIT.limited && status.budget.overBudgetBytes > 0 && (
          <StatusMark kind="word" tone="warn">
            {formatBytes(status.budget.overBudgetBytes)} over your{" "}
            {formatBytes(status.budget.maxBytes)} limit
          </StatusMark>
        )}
      </CardBlock>
      <CardBlock kind="meter">
        <SegmentedMeter
          label="Storage by kind"
          segments={present.map((category) => ({
            key: category.id,
            value: category.totalBytes,
            color: seriesColor(categories.indexOf(category)),
            title: `${category.label}, ${formatBytes(category.totalBytes)}`
          }))}
        />
      </CardBlock>
      <DataTable ruled stale={stale} label="Storage by kind" columns={STORAGE_COLUMNS}>
        {categories.map((category, index) => (
          <DataLine key={category.id}>
            <DataCell>
              <span title={category.description}>
                <ChartKey color={seriesColor(index)}>{category.label}</ChartKey>
              </span>
            </DataCell>
            <DataCell kind="detail">{category.detail}</DataCell>
            <DataCell kind="number">{formatBytes(category.totalBytes)}</DataCell>
            <DataCell kind="share">{share(category.totalBytes)}</DataCell>
            <DataCell kind="action">{action(category.id)}</DataCell>
          </DataLine>
        ))}
      </DataTable>
    </SettingsRows>
  );
}
