import { SettingsRows } from "@/components/layout/SettingsRows";
import { ICON } from "@/lib/theme/icons";
import { statusWord } from "@/domain/status/statusWord";
import { getCommandSandbox } from "@/api/permissions";
import { AlertCircle } from "@/components/icons";
import { useCachedRead } from "@/hooks/useCachedRead";
import { Section } from "@/components/layout/Layout";
import { SettingsSettingRow } from "./SettingsPage";

type LinuxStatus = Exclude<Awaited<ReturnType<typeof getCommandSandbox>>, "not_linux">;

const ROWS: Record<LinuxStatus, { ready: boolean; detail: string }> = {
  ready: { ready: true, detail: "Bubblewrap is ready" },
  missing: {
    ready: false,
    detail: "Bubblewrap not found"
  },
  no_namespaces: {
    ready: false,
    detail: "Bubblewrap can’t create namespaces here"
  },
  failed: {
    ready: false,
    detail: "Bubblewrap can’t start here"
  }
};

export function CommandSandboxSection() {
  const read = useCachedRead("command-sandbox", getCommandSandbox);
  const status = read.value;
  if (status === undefined || status === "not_linux") return null;
  const row = ROWS[status];
  const label = statusWord(row.ready ? "ready" : "unavailable", { unavailable: "Not available" });
  return (
    <Section label="On this computer">
      <SettingsRows>
        <SettingsSettingRow
          title="Command sandbox"
          detail={row.detail}
          lead={
            label === null ? undefined : (
              <span
                className="permission-mark"
                data-mark="denied"
                role="img"
                aria-label={label}
                title={label}
              >
                <AlertCircle size={ICON.MD} aria-hidden />
              </span>
            )
          }
          control={null}
        />
      </SettingsRows>
    </Section>
  );
}
