import { SettingsRows } from "@/components/layout/SettingsRows";
import type { MarketplaceSkill } from "@arden-hq/protocol/skills";
import { type ReactElement } from "react";
import { Check } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { Section } from "@/components/layout/Layout";
import {
  SettingsDataRow,
  SettingsEmpty,
  SettingsError,
  SettingsSkeleton
} from "@/features/settings/components/SettingsPage";
import { settingsErrorMessage } from "@/features/settings/lib/settingsLoadState";
import { ICON } from "@/lib/theme/icons";
import { compactCount, quoted } from "@arden-hq/std/count";
import { ExternalLink } from "@/components/ui/ExternalLink";
import {
  MARKETPLACE_STATE_KIND,
  type MarketplaceState
} from "@/features/settings/lib/marketplaceState";

export function MarketplaceSkills({
  state,
  mutationBusy,
  onInstall,
  onRetry
}: {
  readonly state: MarketplaceState;
  readonly mutationBusy: boolean;
  readonly onInstall: (skill: MarketplaceSkill) => void;
  readonly onRetry: () => void;
}): ReactElement {
  switch (state.kind) {
    case MARKETPLACE_STATE_KIND.tooShort:
      return <SettingsEmpty title="Search skills.sh" detail="Type at least 2 characters." />;
    case MARKETPLACE_STATE_KIND.error:
      return (
        <SettingsError
          title="Couldn’t search skills.sh"
          message={settingsErrorMessage(state.message)}
          onRetry={onRetry}
        />
      );
    case MARKETPLACE_STATE_KIND.loading:
      return (
        <Section label="Results">
          <SettingsRows>
            {[0, 1, 2].map((index) => (
              <SettingsDataRow
                key={index}
                columns="skill"
                title={<SettingsSkeleton width={140} />}
                sub={<SettingsSkeleton width={260} />}
              />
            ))}
          </SettingsRows>
        </Section>
      );
    case MARKETPLACE_STATE_KIND.ready:
      if (state.skills.length === 0) {
        return <SettingsEmpty title={`No skills on skills.sh match ${quoted(state.query)}`} />;
      }
      return (
        <Section label="Results" meta={`${state.skills.length}`}>
          <SettingsRows>
            {state.skills.map((skill) => (
              <SettingsDataRow
                key={skill.id}
                columns="skill"
                title={
                  <ExternalLink href={skill.url} className="settings-skill-name">
                    {skill.name}
                  </ExternalLink>
                }
                sub={`by ${skill.author}, ${skill.source}, ${compactCount(skill.installs)} installs`}
                end={
                  skill.installed ? (
                    <span
                      className="settings-installed-mark"
                      role="img"
                      aria-label="Installed"
                      title="Installed"
                    >
                      <Check size={ICON.SM} />
                    </span>
                  ) : (
                    <Button size="sm" disabled={mutationBusy} onClick={() => onInstall(skill)}>
                      Install
                    </Button>
                  )
                }
              />
            ))}
          </SettingsRows>
        </Section>
      );
  }
}
