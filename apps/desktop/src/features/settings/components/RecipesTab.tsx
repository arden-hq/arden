import { SettingsRows } from "@/components/layout/SettingsRows";
import type { MenuEntry } from "@/lib/menu/model";
import { Toolbar } from "@/components/ui/Toolbar";
import { useViewStore } from "@/stores/view";
import type { SkillRecipe } from "@arden-hq/protocol/skills";
import { useMemo, useRef, useState, type ReactElement } from "react";

import { deleteRecipe, editRecipe, saveRecipe, setRecipeEnabled } from "@/actions/skills";
import { listSkills } from "@/api/skills";
import { MoreHorizontal, Plus } from "@/components/icons";
import { AnimatedValue } from "@/components/ui/AnimatedValue";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import { SearchInput } from "@/components/ui/SearchInput";
import { SwitchControl } from "@/components/ui/SwitchControl";
import { RecipeText } from "@/components/domain/RecipeText";
import type { RecipeSkill } from "@/lib/recipes/blanks";
import { Section } from "@/components/layout/Layout";
import {
  SettingsDataRow,
  SettingsEmpty,
  SettingsError,
  SettingsSkeleton
} from "@/features/settings/components/SettingsPage";
import { settingsErrorMessage } from "@/features/settings/lib/settingsLoadState";
import { skillsInStore } from "@/features/settings/lib/skillsRead";
import { useCachedRead } from "@/hooks/useCachedRead";
import { userErrorText } from "@/lib/format/userErrorText";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { quoted } from "@arden-hq/std/count";
import { SpaceName } from "@/components/domain/space-mark/SpaceName";

const EMPTY_RECIPE: SkillRecipe = { title: "", prompt: "", space_id: null };

export function RecipesTab(): ReactElement {
  const read = useCachedRead("skills", listSkills, { cache: skillsInStore });
  const skills = useStore((state) => state.skills);
  const spaces = useStore((state) => state.spaces.recordsById);
  const [query, setQuery] = useState("");
  const setEditing = useViewStore((state) => state.openRecipeEditor);
  const loadError = read.loading || read.error === null ? null : userErrorText(read.error);
  const loaded = read.value !== undefined || skills.length > 0;

  const needle = query.trim().toLowerCase();
  const { yours, starters } = useMemo(() => {
    const recipes = skills.filter(
      (skill): skill is RecipeSkill => skill.recipe !== null && !skill.name.startsWith("saving-")
    );
    const matches = (skill: RecipeSkill) =>
      !needle || `${skill.recipe.title} ${skill.recipe.prompt}`.toLowerCase().includes(needle);
    return {
      yours: recipes.filter((skill) => !skill.builtin && matches(skill)),
      starters: recipes.filter((skill) => skill.builtin && matches(skill))
    };
  }, [skills, needle]);
  const hasYours = skills.some((skill) => skill.recipe !== null && !skill.builtin);

  const spaceName = (id: string | null) => (id === null ? null : (spaces[id]?.name ?? null));
  const actions: RowActions = {
    spaceName,
    edit: (skill) =>
      setEditing(
        skill.builtin
          ? {
              heading: `New recipe from ${quoted(skill.recipe.title)}`,
              recipe: skill.recipe
            }
          : { heading: "Edit recipe", recipe: skill.recipe, name: skill.name }
      ),
    duplicate: (skill) =>
      void saveRecipe({ ...skill.recipe, title: copyTitle(skill.recipe.title) }),
    moveTo: (skill, spaceId) => void editRecipe(skill.name, { ...skill.recipe, space_id: spaceId }),
    toggle: (skill, enabled) => void setRecipeEnabled(skill.name, enabled),
    remove: (skill) => void deleteRecipe(skill.name, skill.recipe.title)
  };
  const count = yours.length + starters.length;

  return (
    <>
      <Toolbar label="Find recipes">
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder="Search recipes"
          ariaLabel="Search recipes"
          trailing={
            loaded ? (
              <AnimatedValue>{count === 1 ? "1 recipe" : `${count} recipes`}</AnimatedValue>
            ) : undefined
          }
          className="settings-list-search"
        />
        <Button
          variant="primary"
          leadingIcon={Plus}
          onClick={() => setEditing({ heading: "New recipe", recipe: EMPTY_RECIPE })}
        >
          New recipe
        </Button>
      </Toolbar>

      {loadError !== null && !loaded && (
        <SettingsError
          title="Couldn’t load recipes"
          message={settingsErrorMessage(loadError)}
          onRetry={() => void read.refresh()}
        />
      )}
      {loadError === null && !loaded && <LoadingRecipes />}
      {loaded && (
        <>
          <Section label="Yours" meta={`${yours.length}`}>
            {!hasYours && (
              <SettingsEmpty
                title="No recipes yet"
                action={
                  <Button
                    size="sm"
                    onClick={() => setEditing({ heading: "New recipe", recipe: EMPTY_RECIPE })}
                  >
                    New recipe
                  </Button>
                }
              />
            )}
            {hasYours && yours.length === 0 && (
              <SettingsEmpty title={`No recipes match ${quoted(query)}`} />
            )}
            {yours.length > 0 && (
              <SettingsRows>
                {yours.map((skill) => (
                  <RecipeRow key={skill.name} skill={skill} actions={actions} />
                ))}
              </SettingsRows>
            )}
          </Section>
          {starters.length > 0 && (
            <Section label="Starters" meta="Shipped with Arden, offered when none of yours fits">
              <SettingsRows>
                {starters.map((skill) => (
                  <RecipeRow key={skill.name} skill={skill} actions={actions} />
                ))}
              </SettingsRows>
            </Section>
          )}
        </>
      )}
    </>
  );
}

interface RowActions {
  readonly spaceName: (spaceId: string | null) => string | null;
  readonly edit: (skill: RecipeSkill) => void;
  readonly duplicate: (skill: RecipeSkill) => void;
  readonly moveTo: (skill: RecipeSkill, spaceId: string | null) => void;
  readonly toggle: (skill: RecipeSkill, enabled: boolean) => void;
  readonly remove: (skill: RecipeSkill) => void;
}

function RecipeRow({
  skill,
  actions
}: {
  readonly skill: RecipeSkill;
  readonly actions: RowActions;
}): ReactElement {
  const more = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [confirming, setConfirming] = useState(false);
  const spaces = useStore((state) => state.spaces);
  const { recipe } = skill;
  const where = actions.spaceName(recipe.space_id);
  const firstLine = recipe.prompt.split("\n").find((line) => line.trim()) ?? "";
  return (
    <>
      <SettingsDataRow
        columns="recipe"
        muted={!skill.enabled}
        title={
          <button type="button" className="settings-skill-name" onClick={() => actions.edit(skill)}>
            {recipe.title}
          </button>
        }
        sub={<RecipeText text={firstLine} />}
        cell={
          <span className="settings-recipe-where">
            {recipe.space_id !== null && where !== null ? (
              <SpaceName spaceKey={recipe.space_id}>{where}</SpaceName>
            ) : (
              "Everywhere"
            )}
          </span>
        }
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, trigger: e.currentTarget, source: "pointer" });
        }}
        end={
          <>
            <Button
              iconOnly
              ref={more}
              size="sm"
              aria-label={`More for ${recipe.title}`}
              aria-haspopup="menu"
              aria-expanded={menu !== null}
              onClick={(e) => setMenu({ ...menuUnder(e, "end"), source: "keyboard" })}
            >
              <MoreHorizontal size={ICON.SM} />
            </Button>
            <SwitchControl
              checked={skill.enabled}
              onChange={(enabled) => actions.toggle(skill, enabled)}
              aria-label={`Offer ${recipe.title}`}
            />
          </>
        }
      />
      <ContextMenu
        state={menu}
        onClose={() => setMenu(null)}
        ariaLabel="Recipe actions"
        entries={menu ? recipeMenuEntries(skill, actions, spaces, () => setConfirming(true)) : []}
      />
      {!skill.builtin && (
        <ConfirmAction
          anchor={more}
          label={`Delete ${quoted(recipe.title)}`}
          description="The recipe and its files are deleted."
          confirmLabel="Delete recipe"
          open={confirming}
          onOpenChange={setConfirming}
          onConfirm={() => actions.remove(skill)}
        />
      )}
    </>
  );
}

function recipeMenuEntries(
  skill: RecipeSkill,
  actions: RowActions,
  spaces: ReturnType<typeof useStore.getState>["spaces"],
  confirmDelete: () => void
): MenuEntry[] {
  const edit: MenuEntry = {
    id: "edit",
    label: skill.builtin ? "Edit a copy" : "Edit",
    run: () => actions.edit(skill)
  };
  const duplicate: MenuEntry = {
    id: "duplicate",
    label: "Duplicate",
    run: () => actions.duplicate(skill)
  };
  if (skill.builtin) return [edit, duplicate];
  const here = skill.recipe.space_id;
  return [
    edit,
    duplicate,
    {
      id: "shows-in",
      label: "Shows in",
      children: [
        {
          id: "everywhere",
          label: "Everywhere",
          disabled: here === null,
          run: () => actions.moveTo(skill, null)
        },
        ...spaces.recordOrder.flatMap((id) => {
          const space = spaces.recordsById[id];
          if (!space) return [];
          return [
            {
              id: `space:${id}`,
              label: space.name,
              disabled: here === id,
              run: () => actions.moveTo(skill, id)
            }
          ];
        })
      ]
    },
    { id: "sep-delete", type: "separator" },
    { id: "delete", label: "Delete…", tone: "danger", run: confirmDelete }
  ];
}

function LoadingRecipes(): ReactElement {
  return (
    <Section label="Yours">
      <SettingsRows>
        {[0, 1, 2].map((index) => (
          <SettingsDataRow
            key={index}
            columns="recipe"
            title={<SettingsSkeleton width={140} />}
            sub={<SettingsSkeleton width={320} />}
          />
        ))}
      </SettingsRows>
    </Section>
  );
}

function copyTitle(title: string): string {
  return `${title} copy`.slice(0, 80);
}
