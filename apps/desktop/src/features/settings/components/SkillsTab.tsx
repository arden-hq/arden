import {
  SKILL_ORIGIN,
  SKILL_PLACE,
  type MarketplaceSkill,
  type Skill
} from "@arden-hq/protocol/skills";
import { compactCount, countOf, quoted } from "@arden-hq/std/count";
import { useRef, useState, type ReactElement } from "react";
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
import { Section } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { AnimatedValue } from "@/components/ui/AnimatedValue";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { ExternalLink } from "@/components/ui/ExternalLink";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import { MoreRow } from "@/components/ui/PanelRows";
import { rowMenuTriggers } from "@/components/ui/rowMenu";
import { SearchInput } from "@/components/ui/SearchInput";
import { StatusMark } from "@/components/ui/StatusMark";
import { SwitchControl } from "@/components/ui/SwitchControl";
import { Toolbar } from "@/components/ui/Toolbar";
import { useFold } from "@/components/ui/useFold";
import {
  SaveStatus,
  SettingsDataRow,
  SettingsEmpty,
  SettingsError,
  SettingsPageAction,
  SettingsSegmented,
  SettingsSkeletonRows
} from "@/features/settings/components/SettingsPage";
import { useQuery } from "@tanstack/react-query";
import { useMutationState } from "@/hooks/useMutationState";
import { queryClient } from "@/lib/data/queryClient";
import { copyText } from "@/lib/desktop/clipboard";
import { userErrorText } from "@/lib/format/userErrorText";
import type { MenuEntry } from "@/lib/menu/model";
import { useTimeout } from "@/lib/react/useTimeout";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";

type View = "installed" | "browse";
type MarketplaceResult =
  | { kind: "ready"; attempt: number; query: string; skills: ReadonlyArray<MarketplaceSkill> }
  | { kind: "error"; attempt: number; query: string; message: string };
type MarketplaceState =
  | { kind: "too_short"; query: string }
  | { kind: "loading"; query: string }
  | MarketplaceResult;

const VIEW_OPTIONS: ReadonlyArray<{ value: View; label: string }> = [
  { value: "installed", label: "Installed" },
  { value: "browse", label: "Browse" }
];
const NO_SKILLS: Skill[] = [];
const skillPath = (s: Skill) => (s.place.kind === SKILL_PLACE.local ? s.place.path : undefined);

async function readSkills(): Promise<Skill[]> {
  const skills = await listSkills();
  useStore.getState().setSkills(skills);
  return skills;
}

export function SkillsTab(): ReactElement {
  const setSkillsInStore = useStore((s) => s.setSkills);
  const { busy, saved, error, run } = useMutationState();
  const [view, setView] = useState<View>("installed");
  const read = useQuery({ queryKey: ["skills"], queryFn: readSkills }, queryClient);
  const loadError = read.isFetching || read.error === null ? null : userErrorText(read.error);
  const skills = read.error === null ? (read.data ?? null) : NO_SKILLS;
  const refresh = () => read.refetch();
  const [marketplaceResult, setMarketplaceResult] = useState<MarketplaceResult | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const bumpAttempt = () => setAttempt((n) => n + 1);

  const trimmed = query.trim();
  const needle = trimmed.toLowerCase();
  const allSkills = skills ?? [];
  const installed = needle
    ? allSkills.filter((s) => `${s.name} ${s.description}`.toLowerCase().includes(needle))
    : allSkills;

  let marketplace: MarketplaceState = { kind: "loading", query: trimmed };
  if (trimmed.length < 2) marketplace = { kind: "too_short", query: trimmed };
  else if (marketplaceResult !== null && marketplaceResult.attempt === attempt)
    marketplace = marketplaceResult;

  useTimeout(
    (signal) => {
      const curAttempt = attempt;
      const searched = trimmed;
      void searchMarketplaceSkills(searched).then(
        (nextSkills) => {
          if (!signal.aborted)
            setMarketplaceResult({
              kind: "ready",
              attempt: curAttempt,
              query: searched,
              skills: nextSkills
            });
        },
        (failure: unknown) => {
          if (!signal.aborted)
            setMarketplaceResult({
              kind: "error",
              attempt: curAttempt,
              query: searched,
              message: userErrorText(failure)
            });
        }
      );
    },
    view === "browse" && trimmed.length >= 2 ? 300 : null,
    { restartOn: [trimmed, attempt] }
  );

  const showView = (next: View) => {
    if (next === "browse" && view !== "browse") bumpAttempt();
    setView(next);
  };
  const markMarketplace = (match: (item: MarketplaceSkill) => boolean, nextInstalled: boolean) =>
    setMarketplaceResult((cur) =>
      cur?.kind === "ready"
        ? {
            ...cur,
            skills: cur.skills.map((item) =>
              match(item) ? { ...item, installed: nextInstalled } : item
            )
          }
        : cur
    );

  const toggle = (skill: Skill, enabled: boolean) => {
    const apply = (items: Skill[]) =>
      items.map((item) => (item.name === skill.name ? { ...item, enabled } : item));
    queryClient.setQueryData<Skill[]>(["skills"], (cur) => (cur ? apply(cur) : cur));
    setSkillsInStore(apply(useStore.getState().skills));
    void run(async () => {
      try {
        await setSkillEnabled(skill.name, enabled);
      } catch (e) {
        await refresh();
        throw e;
      }
      await refresh();
    });
  };

  let count: string | undefined;
  if (view === "installed")
    count = skills === null ? undefined : countOf(installed.length, "skill");
  else if (marketplace.kind === "ready") count = countOf(marketplace.skills.length, "skill");

  return (
    <>
      <SettingsPageAction>
        <SaveStatus busy={busy} saved={saved} />
      </SettingsPageAction>
      <Toolbar label="Find skills">
        <SettingsSegmented variant="pill" value={view} options={VIEW_OPTIONS} onChange={showView} />
        <SearchInput
          value={query}
          onChange={(next) => {
            if (next.trim() !== trimmed) bumpAttempt();
            setQuery(next);
          }}
          placeholder={view === "installed" ? "Search skills" : "Search skills.sh"}
          ariaLabel={view === "installed" ? "Search installed skills" : "Search skills.sh"}
          busy={view === "browse" && marketplace.kind === "loading"}
          trailing={count === undefined ? undefined : <AnimatedValue>{count}</AnimatedValue>}
          fill
        />
      </Toolbar>

      {error && <SettingsError title="Couldn’t update skill" message={error} />}

      {view === "browse" && (
        <MarketplaceSkills
          state={marketplace}
          busy={busy}
          onRetry={bumpAttempt}
          onInstall={(skill) =>
            void run(async () => {
              await installMarketplaceSkill(skill.id);
              await refresh();
              markMarketplace((item) => item.id === skill.id, true);
            })
          }
        />
      )}
      {view === "installed" && loadError !== null && (
        <SettingsError
          title="Couldn’t load skills"
          message={loadError}
          onRetry={() => void refresh()}
        />
      )}
      {view === "installed" && loadError === null && skills === null && (
        <Section label="Yours">
          <SettingsSkeletonRows columns="skill" title={140} sub={320} />
        </Section>
      )}
      {view === "installed" && loadError === null && skills !== null && (
        <InstalledSkills
          skills={installed}
          query={trimmed}
          busy={busy}
          onToggle={toggle}
          onBrowse={() => showView("browse")}
          onRemove={(skill) =>
            void run(async () => {
              await removeSkill(skill.name);
              await refresh();
              markMarketplace((item) => item.name === skill.name, false);
            })
          }
        />
      )}
    </>
  );
}

function MarketplaceSkills({
  state,
  busy,
  onInstall,
  onRetry
}: {
  state: MarketplaceState;
  busy: boolean;
  onInstall: (skill: MarketplaceSkill) => void;
  onRetry: () => void;
}) {
  switch (state.kind) {
    case "too_short":
      return <SettingsEmpty title="Search skills.sh" detail="Type at least 2 characters." />;
    case "error":
      return (
        <SettingsError
          title="Couldn’t search skills.sh"
          message={state.message}
          onRetry={onRetry}
        />
      );
    case "loading":
      return (
        <Section label="Results">
          <SettingsSkeletonRows columns="skill" title={140} sub={260} />
        </Section>
      );
    case "ready":
      if (state.skills.length === 0)
        return <SettingsEmpty title={`No skills on skills.sh match ${quoted(state.query)}`} />;
      return (
        <Section label="Results" meta={`${state.skills.length}`}>
          <SettingsRows>
            {state.skills.map((skill) => (
              <SettingsDataRow
                key={skill.id}
                columns="skill"
                title={
                  <ExternalLink href={skill.url} name>
                    {skill.name}
                  </ExternalLink>
                }
                sub={`by ${skill.author}, ${skill.source}, ${compactCount(skill.installs)} installs`}
                endKind={skill.installed ? "icon" : "value"}
                end={
                  skill.installed ? (
                    <StatusMark kind="glyph" label="Installed">
                      <Check size={ICON.SM} />
                    </StatusMark>
                  ) : (
                    <Button size="sm" disabled={busy} onClick={() => onInstall(skill)}>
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

function SkillName({ skill }: { skill: Skill }) {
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

function InstalledSkills({
  skills,
  query,
  busy,
  onRemove,
  onToggle,
  onBrowse
}: {
  skills: ReadonlyArray<Skill>;
  query: string;
  busy: boolean;
  onRemove: (skill: Skill) => void;
  onToggle: (skill: Skill, enabled: boolean) => void;
  onBrowse: () => void;
}) {
  const shared = skills.filter(
    (s) => s.place.kind === SKILL_PLACE.local && s.place.origin === SKILL_ORIGIN.shared
  );
  const sharedFold = useFold(shared);
  if (query && skills.length === 0)
    return <SettingsEmpty title={`No skills match ${quoted(query)}`} />;
  const yours = skills.filter(
    (s) => s.place.kind === SKILL_PLACE.local && s.place.origin !== SKILL_ORIGIN.shared
  );
  const builtins = skills.filter((s) => s.place.kind === SKILL_PLACE.builtin);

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
          meta={`${shared.length}, from ~/.agents/skills`}
          fold={{ defaultOpen: false }}
        >
          <SettingsRows>
            {sharedFold.shown.map((skill) => (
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

function YourSkillRow({
  skill,
  busy,
  onRemove,
  onToggle
}: {
  skill: Skill;
  busy: boolean;
  onRemove: (skill: Skill) => void;
  onToggle: (skill: Skill, enabled: boolean) => void;
}) {
  const more = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [confirming, setConfirming] = useState(false);
  const triggers = rowMenuTriggers(setMenu);
  const path = skillPath(skill);
  const entries: MenuEntry[] = menu
    ? [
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
          run: () => onToggle(skill, !skill.enabled)
        },
        { id: "sep-remove", type: "separator" },
        {
          id: "remove",
          label: "Remove…",
          tone: "danger",
          disabled: busy,
          run: () => setConfirming(true)
        }
      ]
    : [];

  return (
    <>
      <SettingsDataRow
        columns="skill"
        title={<SkillName skill={skill} />}
        sub={skill.description}
        onKeyDown={triggers.onKeyDown}
        onContextMenu={triggers.onContextMenu}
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
        entries={entries}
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
