import { SettingsRows } from "@/components/layout/SettingsRows";
import type { ToolAction, ToolCatalogEntry } from "@arden-hq/protocol/tools";
import { BookOpen01, Pencil, SquarePen, Zap } from "@/components/icons";
import { ToolDescription } from "@/features/settings/components/ToolDescription";
import { SettingsDataRow } from "@/features/settings/components/SettingsPage";
import { ICON } from "@/lib/theme/icons";
import { toolDisplayName } from "@/domain/activity/toolTitle";

const ACCESS: Record<ToolAction, { label: string; Icon: typeof BookOpen01 }> = {
  read: { label: "Read", Icon: BookOpen01 },
  draft: { label: "Draft", Icon: Pencil },
  write: { label: "Write", Icon: SquarePen },
  execute: { label: "Run", Icon: Zap }
};

function ToolSettingRow({ tool }: { tool: ToolCatalogEntry }) {
  const access = ACCESS[tool.effectivePolicy.action];
  return (
    <SettingsDataRow
      columns="tool"
      wrap
      title={toolDisplayName(tool.displayName)}
      sub={tool.description ? <ToolDescription text={tool.description} /> : undefined}
      cell={
        <span className="settings-tool-access" data-access={tool.effectivePolicy.action}>
          <access.Icon size={ICON.XS} aria-hidden="true" />
          {access.label}
        </span>
      }
    />
  );
}

export function ToolTable({
  tools
}: {
  tools: ReadonlyArray<ToolCatalogEntry>;
}): React.JSX.Element {
  return (
    <SettingsRows>
      {tools.map((tool) => (
        <ToolSettingRow key={tool.name} tool={tool} />
      ))}
    </SettingsRows>
  );
}
