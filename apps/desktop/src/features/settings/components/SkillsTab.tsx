import { rowMenuTriggers } from "@/components/ui/rowMenu";
import { SettingsRows } from "@/components/layout/SettingsRows";
import type { MenuEntry } from "@/lib/menu/model";
import { MoreRow } from "@/components/ui/PanelRows";
import { useFold } from "@/components/ui/useFold";
import { Toolbar } from "@/components/ui/Toolbar";
import {
  SKILL_ORIGIN,
  SKILL_PLACE,
  type MarketplaceSkill,
  type Skill
} from "@arden-hq/protocol/skills";
import { useMemo, useRef, useState, type ReactElement } from "react";
import { useTimeout } from "@/lib/react/useTimeout";
import { revealLocalPath } from "@/actions/localFiles";
import { viewSkill } from "@/actions/skills";
import {
  installMarketplaceSkill,
  listSkills,
  removeSkill,
  searchMarketplaceSkills,
  setSkillEnabled
} from "@/api/skills";
import { MoreHorizontal } from "@/components/icons";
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
import { useCachedRead } from "@/hooks/useCachedRead";
import { useMutationState } from "@/hooks/useMutationState";
import { useStore } from "@/stores";
import { userErrorText } from "@/lib/format/userErrorText";
import { ICON } from "@/lib/theme/icons";
import { quoted } from "@arden-hq/std/count";
import { MarketplaceSkills } from "@/features/settings/components/MarketplaceSkills";
import {
  MARKETPLACE_SEARCH_DELAY_MS,
  formatSkillCount,
  shownMarketplace,
  type MarketplaceResult,
  type MarketplaceState,
  MARKETPLACE_STATE_KIND
} from "@/features/settings/lib/marketplaceState";

const VIEW = { installed: "installed", browse: "browse" } as const;
type View = (typeof VIEW)[keyof typeof VIEW];
const { Tabs, Tab } = createTabs<View>();

const SHARED_ROOT = "~/.agents/skills";

const NO_SKILLS: Skill[] = [];

async function readSkills(): Promise<Skill[]> {
  const skills = await listSkills();
  useStore.getState().setSkills(skills);
  return skills;
}

export function SkillsTab(): ReactElement {
  const setSkillsInStore = useStore((state) => state.setSkills);
  const { busy, saved, error, run } = useMutationState();
  const [view, setView] = useState<View>("installed");
  const read = useCachedRead("skills", readSkills);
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
    const all = skills ?? [];
    if (!needle) return all;
    return all.filter((skill) =>
      `${skill.name} ${skill.description}`.toLowerCase().includes(needle)
    );
  }, [skills, needle]);
  const marketplace = shownMarketplace(marketplaceResult, marketplaceQuery, marketplaceAttempt);

  useTimeout(
    (signal) => {
      const attempt = marketplaceAttempt;
      const searched = marketplaceQuery;
      void searchMarketplaceSkills(searched).then(
        (nextSkills) => {
          if (!signal.aborted)
            setMarketplaceResult({ kind: "ready", attempt, query: searched, skills: nextSkills });
        },
        (failure: unknown) => {
          if (signal.aborted) return;
          setMarketplaceResult({
            kind: "error",
            attempt,
            query: searched,
            message: userErrorText(failure)
          });
        }
      );
    },
    view === VIEW.browse && marketplaceQuery.length >= 2 ? MARKETPLACE_SEARCH_DELAY_MS : null,
    { restartOn: [marketplaceQuery, marketplaceAttempt] }
  );

  const showView = (next: View): void => {
    if (next === VIEW.browse && view !== VIEW.browse) nextMarketplaceAttempt();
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
        current?.kind === MARKETPLACE_STATE_KIND.ready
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
        current?.kind === MARKETPLACE_STATE_KIND.ready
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
          placeholder={view === VIEW.installed ? "Search skills" : "Search skills.sh"}
          ariaLabel={view === VIEW.installed ? "Search installed skills" : "Search skills.sh"}
          busy={view === VIEW.browse && marketplace.kind === MARKETPLACE_STATE_KIND.loading}
          trailing={count === undefined ? undefined : <AnimatedValue>{count}</AnimatedValue>}
          fill
        />
      </Toolbar>

      {error && <SettingsError title="Couldn’t update skill" message={error} />}

      {view === VIEW.browse && (
        <MarketplaceSkills
          state={marketplace}
          mutationBusy={busy}
          onInstall={install}
          onRetry={nextMarketplaceAttempt}
        />
      )}
      {view === VIEW.installed && loadError !== null && (
        <SettingsError
          title="Couldn’t load skills"
          message={settingsErrorMessage(loadError)}
          onRetry={() => void refresh()}
        />
      )}
      {view === VIEW.installed && loadError === null && skills === null && <LoadingSkills />}
      {view === VIEW.installed && loadError === null && skills !== null && (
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
  if (view === VIEW.installed)
    return skills === null ? undefined : formatSkillCount(installed.length);
  return marketplace.kind === MARKETPLACE_STATE_KIND.ready
    ? formatSkillCount(marketplace.skills.length)
    : undefined;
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
  const shared = skills.filter(
    (skill) => skill.place.kind === SKILL_PLACE.local && skill.place.origin === SKILL_ORIGIN.shared
  );
  const sharedFold = useFold(shared);
  if (query && skills.length === 0) {
    return <SettingsEmpty title={`No skills match ${quoted(query)}`} />;
  }
  const yours = skills.filter(
    (skill) => skill.place.kind === SKILL_PLACE.local && skill.place.origin !== SKILL_ORIGIN.shared
  );
  const builtins = skills.filter((skill) => skill.place.kind === SKILL_PLACE.builtin);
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

function skillPath(skill: Skill): string | undefined {
  return skill.place.kind === SKILL_PLACE.local ? skill.place.path : undefined;
}

function SkillName({ skill }: { readonly skill: Skill }): ReactElement {
  return (
    <Button
      variant="bare"
      textRole="name"
      onClick={() => void viewSkill(skill.name)}
      title={skillPath(skill) ?? skill.name}
    >
      {skill.name}
    </Button>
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
  const path = skillPath(skill);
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
