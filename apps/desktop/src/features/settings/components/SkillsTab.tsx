import { rowMenuTriggers } from "@/components/ui/rowMenu";
import { SettingsRows } from "@/components/layout/SettingsRows";
import type { MenuEntry } from "@/lib/menu/model";
import { MoreRow } from "@/components/ui/PanelRows";
import { useFold } from "@/components/ui/useFold";
import { Toolbar } from "@/components/ui/Toolbar";
import type { MarketplaceSkill, Skill } from "@arden-hq/protocol/skills";
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";

import { revealLocalPath } from "@/actions/localFiles";
import { viewSkill } from "@/actions/skills";
import {
  installMarketplaceSkill,
  listSkills,
  removeSkill,
  searchMarketplaceSkills,
  setSkillEnabled
} from "@/api/skills";
import { Check, MoreHorizontal } from "@/components/icons";
import { AnimatedValue } from "@/components/ui/AnimatedValue";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import { SearchInput } from "@/components/ui/SearchInput";
import { SwitchControl } from "@/components/ui/SwitchControl";
import { createTabs } from "@/components/ui/Tabs";
import { SaveStatus } from "@/features/settings/components/SaveStatus";
import { Section } from "@/components/layout/Layout";
import {
  SettingsDataRow,
  SettingsEmpty,
  SettingsError,
  SettingsPageAction,
  SettingsSkeleton
} from "@/features/settings/components/SettingsPage";
import { copyText } from "@/lib/desktop/clipboard";
import { settingsErrorMessage } from "@/features/settings/lib/settingsLoadState";
import { skillsInStore } from "@/features/settings/lib/skillsRead";
import { useCachedRead } from "@/hooks/useCachedRead";
import { useMutationState } from "@/hooks/useMutationState";
import { useStore } from "@/stores";
import { userErrorText } from "@/lib/format/userErrorText";
import { ICON } from "@/lib/theme/icons";
import { compactCount, quoted } from "@arden-hq/std/count";

type View = "installed" | "browse";
const { Tabs, Tab } = createTabs<View>();
type MarketplaceResult =
  | {
      readonly kind: "ready";
      readonly attempt: number;
      readonly query: string;
      readonly skills: ReadonlyArray<MarketplaceSkill>;
    }
  | {
      readonly kind: "error";
      readonly attempt: number;
      readonly query: string;
      readonly message: string;
    };
type MarketplaceState =
  | { readonly kind: "too_short"; readonly query: string }
  | { readonly kind: "loading"; readonly query: string }
  | MarketplaceResult;

function shownMarketplace(
  result: MarketplaceResult | null,
  query: string,
  attempt: number
): MarketplaceState {
  if (query.length < 2) return { kind: "too_short", query };
  if (result !== null && result.attempt === attempt) return result;
  return { kind: "loading", query };
}

const MARKETPLACE_SEARCH_DELAY_MS = 300;
const SHARED_ROOT = "~/.agents/skills";

const NO_SKILLS: Skill[] = [];

export function SkillsTab(): ReactElement {
  const setSkillsInStore = useStore((state) => state.setSkills);
  const { busy, saved, error, run } = useMutationState();
  const [view, setView] = useState<View>("installed");
  const read = useCachedRead("skills", listSkills, { cache: skillsInStore });
  const loadError = read.loading || read.error === null ? null : userErrorText(read.error);
  const skills = read.error === null ? (read.value ?? null) : NO_SKILLS;
  const refresh = read.refresh;
  const [marketplaceResult, setMarketplaceResult] = useState<MarketplaceResult | null>(null);
  const [marketplaceAttempt, setMarketplaceAttempt] = useState(0);
  const nextMarketplaceAttempt = () => setMarketplaceAttempt((current) => current + 1);
  const [query, setQuery] = useState("");

  const needle = query.trim().toLowerCase();
  const marketplaceQuery = query.trim();
  const installed = useMemo(() => {
    const all = (skills ?? []).filter((skill) => skill.recipe === null);
    if (!needle) return all;
    return all.filter((skill) =>
      `${skill.name} ${skill.description}`.toLowerCase().includes(needle)
    );
  }, [skills, needle]);
  const marketplace = shownMarketplace(marketplaceResult, marketplaceQuery, marketplaceAttempt);

  useEffect(() => {
    if (view !== "browse" || marketplaceQuery.length < 2) return;
    let active = true;
    const attempt = marketplaceAttempt;
    const timer = window.setTimeout(() => {
      void searchMarketplaceSkills(marketplaceQuery).then(
        (nextSkills) => {
          if (active)
            setMarketplaceResult({
              kind: "ready",
              attempt,
              query: marketplaceQuery,
              skills: nextSkills
            });
        },
        (failure: unknown) => {
          if (!active) return;
          setMarketplaceResult({
            kind: "error",
            attempt,
            query: marketplaceQuery,
            message: userErrorText(failure)
          });
        }
      );
    }, MARKETPLACE_SEARCH_DELAY_MS);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [view, marketplaceQuery, marketplaceAttempt]);

  const showView = (next: View): void => {
    if (next === "browse" && view !== "browse") nextMarketplaceAttempt();
    setView(next);
  };
  const changeQuery = (next: string): void => {
    if (next.trim() !== marketplaceQuery) nextMarketplaceAttempt();
    setQuery(next);
  };

  function toggle(skill: Skill, enabled: boolean): void {
    const apply = (items: Skill[]): Skill[] =>
      items.map((item) => (item.name === skill.name ? { ...item, enabled } : item));
    read.mutate((current) => (current ? apply(current) : current));
    setSkillsInStore(apply(useStore.getState().skills));
    void run(async () => {
      try {
        await setSkillEnabled(skill.name, enabled);
      } catch (updateError) {
        await refresh();
        throw updateError;
      }
      await refresh();
    });
  }

  function remove(skill: Skill): void {
    void run(async () => {
      await removeSkill(skill.name);
      await refresh();
      setMarketplaceResult((current) =>
        current?.kind === "ready"
          ? {
              ...current,
              skills: current.skills.map((item) =>
                item.name === skill.name ? { ...item, installed: false } : item
              )
            }
          : current
      );
    });
  }

  function install(skill: MarketplaceSkill): void {
    void run(async () => {
      await installMarketplaceSkill(skill.id);
      await refresh();
      setMarketplaceResult((current) =>
        current?.kind === "ready"
          ? {
              ...current,
              skills: current.skills.map((item) =>
                item.id === skill.id ? { ...item, installed: true } : item
              )
            }
          : current
      );
    });
  }

  const count = shownCount({ view, skills, installed, marketplace });

  return (
    <>
      <SettingsPageAction>
        <SaveStatus busy={busy} saved={saved} />
      </SettingsPageAction>
      <Toolbar label="Find skills">
        <Tabs variant="pill" value={view} onChange={showView}>
          <Tab value="installed">Installed</Tab>
          <Tab value="browse">Browse</Tab>
        </Tabs>
        <SearchInput
          value={query}
          onChange={changeQuery}
          placeholder={view === "installed" ? "Search skills" : "Search skills.sh"}
          ariaLabel={view === "installed" ? "Search installed skills" : "Search skills.sh"}
          busy={view === "browse" && marketplace.kind === "loading"}
          trailing={count === undefined ? undefined : <AnimatedValue>{count}</AnimatedValue>}
          className="settings-list-search"
        />
      </Toolbar>

      {error && <SettingsError title="Couldn’t update skill" message={error} />}

      {view === "browse" && (
        <MarketplaceSkills
          state={marketplace}
          mutationBusy={busy}
          onInstall={install}
          onRetry={nextMarketplaceAttempt}
        />
      )}
      {view === "installed" && loadError !== null && (
        <SettingsError
          title="Couldn’t load skills"
          message={settingsErrorMessage(loadError)}
          onRetry={() => void refresh()}
        />
      )}
      {view === "installed" && loadError === null && skills === null && <LoadingSkills />}
      {view === "installed" && loadError === null && skills !== null && (
        <InstalledSkills
          skills={installed}
          query={query.trim()}
          busy={busy}
          onRemove={remove}
          onToggle={toggle}
          onBrowse={() => showView("browse")}
        />
      )}
    </>
  );
}

function shownCount({
  view,
  skills,
  installed,
  marketplace
}: {
  view: View;
  skills: ReadonlyArray<Skill> | null;
  installed: ReadonlyArray<Skill>;
  marketplace: MarketplaceState;
}): string | undefined {
  if (view === "installed") return skills === null ? undefined : formatSkillCount(installed.length);
  return marketplace.kind === "ready" ? formatSkillCount(marketplace.skills.length) : undefined;
}

function LoadingSkills(): ReactElement {
  return (
    <Section label="Yours">
      <SettingsRows>
        {[0, 1, 2].map((index) => (
          <SettingsDataRow
            key={index}
            columns="skill"
            title={<SettingsSkeleton width={140} />}
            sub={<SettingsSkeleton width={320} />}
          />
        ))}
      </SettingsRows>
    </Section>
  );
}

function InstalledSkills({
  skills,
  query,
  busy,
  onRemove,
  onToggle,
  onBrowse
}: {
  readonly skills: ReadonlyArray<Skill>;
  readonly query: string;
  readonly busy: boolean;
  readonly onRemove: (skill: Skill) => void;
  readonly onToggle: (skill: Skill, enabled: boolean) => void;
  readonly onBrowse: () => void;
}): ReactElement {
  const shared = skills.filter((skill) => !skill.builtin && skill.origin === "shared");
  const sharedFold = useFold(shared);
  if (query && skills.length === 0) {
    return <SettingsEmpty title={`No skills match ${quoted(query)}`} />;
  }
  const yours = skills.filter((skill) => !skill.builtin && skill.origin !== "shared");
  const builtins = skills.filter((skill) => skill.builtin);
  const visibleShared = sharedFold.shown;
  return (
    <>
      {(yours.length > 0 || !query) && (
        <Section label="Yours" meta={yours.length > 0 ? `${yours.length}` : undefined}>
          {yours.length === 0 ? (
            <SettingsEmpty
              title="No skills yet"
              action={
                <Button size="sm" onClick={onBrowse}>
                  Browse skills.sh
                </Button>
              }
            />
          ) : (
            <SettingsRows>
              {yours.map((skill) => (
                <YourSkillRow
                  key={skill.name}
                  skill={skill}
                  busy={busy}
                  onRemove={onRemove}
                  onToggle={onToggle}
                />
              ))}
            </SettingsRows>
          )}
        </Section>
      )}
      {shared.length > 0 && (
        <Section
          label="Shared with your other agents"
          meta={`${shared.length}, from ${SHARED_ROOT}`}
          fold={{ defaultOpen: false }}
        >
          <SettingsRows>
            {visibleShared.map((skill) => (
              <SettingsDataRow
                key={skill.name}
                columns="skill"
                title={<SkillName skill={skill} />}
                sub={skill.description}
                end={
                  <SwitchControl
                    checked={skill.enabled}
                    onChange={(enabled) => onToggle(skill, enabled)}
                    aria-label={`Use ${skill.name}`}
                  />
                }
              />
            ))}
            {sharedFold.hidden > 0 && (
              <MoreRow hidden={sharedFold.hidden} onShow={sharedFold.unfold} />
            )}
          </SettingsRows>
        </Section>
      )}
      {builtins.length > 0 && (
        <Section
          label="Built in"
          meta={`${builtins.length}, always on`}
          fold={{ defaultOpen: false }}
        >
          <SettingsRows>
            {builtins.map((skill) => (
              <SettingsDataRow
                key={skill.name}
                columns="skill"
                title={<SkillName skill={skill} />}
                sub={skill.description}
              />
            ))}
          </SettingsRows>
        </Section>
      )}
    </>
  );
}

function SkillName({ skill }: { readonly skill: Skill }): ReactElement {
  return (
    <button
      type="button"
      className="settings-skill-name"
      onClick={() => void viewSkill(skill.name)}
      title={skill.path ?? skill.name}
    >
      {skill.name}
    </button>
  );
}

function YourSkillRow({
  skill,
  busy,
  onRemove,
  onToggle
}: {
  readonly skill: Skill;
  readonly busy: boolean;
  readonly onRemove: (skill: Skill) => void;
  readonly onToggle: (skill: Skill, enabled: boolean) => void;
}): ReactElement {
  const more = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [confirming, setConfirming] = useState(false);
  const menuTriggers = rowMenuTriggers(setMenu);
  return (
    <>
      <SettingsDataRow
        columns="skill"
        title={<SkillName skill={skill} />}
        sub={skill.description}
        onKeyDown={menuTriggers.onKeyDown}
        onContextMenu={menuTriggers.onContextMenu}
        end={
          <>
            <Button
              iconOnly
              ref={more}
              size="sm"
              aria-label={`More for ${skill.name}`}
              aria-haspopup="menu"
              aria-expanded={menu !== null}
              onClick={(e) => setMenu({ ...menuUnder(e, "end"), source: "keyboard" })}
            >
              <MoreHorizontal size={ICON.SM} />
            </Button>
            <SwitchControl
              checked={skill.enabled}
              onChange={(enabled) => onToggle(skill, enabled)}
              aria-label={`Use ${skill.name}`}
            />
          </>
        }
      />
      <ContextMenu
        state={menu}
        onClose={() => setMenu(null)}
        ariaLabel="Skill actions"
        entries={
          menu
            ? skillMenuEntries(skill, { busy, onToggle, onRemove: () => setConfirming(true) })
            : []
        }
      />
      <ConfirmAction
        anchor={more}
        label={`Remove ${skill.name}`}
        description="The skill and its files are deleted."
        confirmLabel="Remove skill"
        busy={busy}
        open={confirming}
        onOpenChange={setConfirming}
        onConfirm={() => onRemove(skill)}
      />
    </>
  );
}

function skillMenuEntries(
  skill: Skill,
  row: {
    readonly busy: boolean;
    readonly onToggle: (skill: Skill, enabled: boolean) => void;
    readonly onRemove: () => void;
  }
): MenuEntry[] {
  const path = skill.path;
  return [
    { id: "open", label: "Open", run: () => void viewSkill(skill.name) },
    ...(path
      ? [{ id: "reveal", label: "Show in Finder", run: () => void revealLocalPath(path) }]
      : []),
    { id: "sep-copy", type: "separator" },
    { id: "copy-name", label: "Copy name", run: () => void copyText(skill.name) },
    ...(path ? [{ id: "copy-path", label: "Copy path", run: () => void copyText(path) }] : []),
    { id: "sep-toggle", type: "separator" },
    {
      id: "toggle",
      label: skill.enabled ? "Disable" : "Enable",
      run: () => row.onToggle(skill, !skill.enabled)
    },
    { id: "sep-remove", type: "separator" },
    {
      id: "remove",
      label: "Remove…",
      tone: "danger",
      disabled: row.busy,
      run: row.onRemove
    }
  ];
}

function MarketplaceSkills({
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
    case "too_short":
      return <SettingsEmpty title="Search skills.sh" detail="Type at least 2 characters." />;
    case "error":
      return (
        <SettingsError
          title="Couldn’t search skills.sh"
          message={settingsErrorMessage(state.message)}
          onRetry={onRetry}
        />
      );
    case "loading":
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
    case "ready":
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
                  <a
                    href={skill.url}
                    target="_blank"
                    rel="noreferrer"
                    className="settings-skill-name"
                  >
                    {skill.name}
                  </a>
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

function formatSkillCount(count: number): string {
  return count === 1 ? "1 skill" : `${count} skills`;
}
