import { SettingsLink } from "@/features/settings/components/SettingsPage";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { ICON } from "@/lib/theme/icons";
import {
  CLI_TOOLS_PATH_SOURCE,
  CLI_TOOL_LOGIN,
  CLI_TOOL_SIGN_IN,
  CLI_TOOL_SKILL,
  CLI_TOOL_VERSION,
  type CliTool,
  type CliToolsReport
} from "@arden-hq/protocol/cli-tools";
import type { JSX, ReactNode } from "react";
import { viewSkill } from "@/actions/skills";
import { typeInNewTerminal } from "@/actions/terminalInput";
import { BrandMark } from "@/components/brand/BrandMark";
import { ConnectionAction } from "@/features/settings/components/mcp/connectionStatus";
import { Section } from "@/components/layout/Layout";
import { SettingsDataRow, SettingsStatus } from "@/features/settings/components/SettingsPage";
import { formatRelativePastAgo } from "@/lib/format/format";
import { useStore } from "@/stores";

const CLI_BRANDS: Readonly<Record<string, string>> = { gh: "github" };

export function CliToolsSection({
  report,
  tools,
  checking,
  onCheckAgain
}: {
  report: CliToolsReport;
  tools: ReadonlyArray<CliTool>;
  checking: boolean;
  onCheckAgain: () => void;
}): JSX.Element {
  const openPanel = useStore((state) => state.openPanel);
  const openSkill = (name: string) => {
    openPanel({ panel: "settings", tab: "skills" });
    void viewSkill(name);
  };
  return (
    <Section
      label="Command-line tools"
      meta={`${tools.length}`}
      foot={
        <>
          {report.path_source === CLI_TOOLS_PATH_SOURCE.loginShell
            ? "Found on the PATH your terminal uses."
            : "Found on Arden’s own PATH."}{" "}
          {checking ? (
            <span role="status">Checking…</span>
          ) : (
            <>
              Checked {formatRelativePastAgo(report.checked_at)}.{" "}
              <SettingsLink onClick={onCheckAgain}>Check again</SettingsLink>
            </>
          )}
        </>
      }
    >
      <SettingsRows>
        {tools.map((tool) => (
          <SettingsDataRow
            key={tool.id}
            columns="connection"
            lead={
              <BrandMark slug={CLI_BRANDS[tool.id] ?? tool.id} label={tool.name} size={ICON.XL} />
            }
            title={tool.name}
            tag={
              tool.version.kind === CLI_TOOL_VERSION.reported
                ? `${tool.command} ${tool.version.text}`
                : tool.command
            }
            sub={skillLine(tool.skill)}
            cell={signInStatus(tool.sign_in)}
            end={toolAction(tool, openSkill)}
          />
        ))}
      </SettingsRows>
    </Section>
  );
}

function skillLine(skill: CliTool["skill"]): ReactNode {
  switch (skill.kind) {
    case CLI_TOOL_SKILL.builtIn:
      return (
        <>
          Uses the built-in <b>{skill.name}</b> Skill
        </>
      );
    case CLI_TOOL_SKILL.installed:
      return skill.enabled ? (
        <>
          Uses your <b>{skill.name}</b> Skill
        </>
      ) : (
        <>
          Your <b>{skill.name}</b> Skill is off
        </>
      );
    case CLI_TOOL_SKILL.none:
      return "No Skill yet";
  }
}

function signInStatus(signIn: CliTool["sign_in"]): ReactNode {
  switch (signIn) {
    case CLI_TOOL_SIGN_IN.signedIn:
      return <SettingsStatus word="Signed in" />;
    case CLI_TOOL_SIGN_IN.signedOut:
      return <SettingsStatus word="Not signed in" tone="warn" />;
    case CLI_TOOL_SIGN_IN.unknown:
      return null;
  }
}

function toolAction(tool: CliTool, openSkill: (name: string) => void): ReactNode {
  const login = tool.login;
  if (tool.sign_in === CLI_TOOL_SIGN_IN.signedOut && login.kind === CLI_TOOL_LOGIN.command)
    return (
      <ConnectionAction
        label="Sign in"
        title={tool.name}
        disabled={false}
        onClick={() => void typeInNewTerminal(login.command)}
      />
    );
  if (tool.skill.kind === CLI_TOOL_SKILL.none) return null;
  const name = tool.skill.name;
  return (
    <ConnectionAction
      label="Open Skill"
      title={tool.name}
      disabled={false}
      onClick={() => openSkill(name)}
    />
  );
}
