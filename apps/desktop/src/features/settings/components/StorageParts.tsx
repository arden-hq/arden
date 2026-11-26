import { SettingsRows } from "@/components/layout/SettingsRows";
import type {
  StorageCategory,
  StorageCleanupPlan,
  StorageOverview
} from "@arden-hq/protocol/storage";
import { SegmentedMeter } from "@/components/ui/Meter";
import { useBackfillLine } from "./useBackfillLine";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import {
  SettingsDataRow,
  SettingsTable,
  SettingsSettingRow,
  SettingsSkeleton
} from "@/features/settings/components/SettingsPage";
import { ChartKey } from "@/components/ui/charts/ChartSwatch";
import { seriesColor } from "@/components/ui/charts/series";
import { StatusMark } from "@/components/ui/StatusMark";
import { formatBytes } from "@arden-hq/std/count";
import { CardBlock } from "@/components/layout/Layout";
import { actionLine } from "@/features/settings/lib/storageUsage";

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
        <SettingsTable>
          <tbody>
            {[0, 1, 2, 3].map((index) => (
              <tr key={index}>
                <td>
                  <SettingsSkeleton width={110} />
                </td>
                <td>
                  <SettingsSkeleton width={90} />
                </td>
                <td className="settings-num">
                  <SettingsSkeleton width={48} />
                </td>
              </tr>
            ))}
          </tbody>
        </SettingsTable>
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
        <span className="settings-space-total">{formatBytes(total)}</span>
        {backfill !== undefined && (
          <StatusMark kind="word" live>
            {backfill}
          </StatusMark>
        )}
        {status.maxBytes !== null && status.overBudgetBytes > 0 && (
          <StatusMark kind="word" tone="warn">
            {formatBytes(status.overBudgetBytes)} over your {formatBytes(status.maxBytes)} limit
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
      <SettingsTable data-stale={stale || undefined}>
        <thead>
          <tr>
            <th>What</th>
            <th />
            <th className="settings-num">Size</th>
            <th className="settings-num">Share</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {categories.map((category, index) => (
            <tr key={category.id}>
              <td title={category.description}>
                <ChartKey color={seriesColor(index)}>{category.label}</ChartKey>
              </td>
              <td className="settings-detail">{category.detail}</td>
              <td className="settings-num">{formatBytes(category.totalBytes)}</td>
              <td className="settings-num settings-share">{share(category.totalBytes)}</td>
              <td className="settings-table-action">{action(category.id)}</td>
            </tr>
          ))}
        </tbody>
      </SettingsTable>
    </SettingsRows>
  );
}
