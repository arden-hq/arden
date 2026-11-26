import { Button } from "@/components/ui/Button";
import { SurfaceFoot } from "@/components/layout/SurfaceFoot";
import { Stack } from "@/components/layout/Layout";
import { TEMPLATES } from "@/features/automations/lib/templates";

export function AutomationTemplates({
  templates,
  onPick
}: {
  templates: typeof TEMPLATES;
  onPick: (template: (typeof TEMPLATES)[number]) => void;
}): React.JSX.Element {
  return (
    <Stack>
      <span className="text-[length:var(--text-metadata)] font-semibold text-muted">
        Start with a template
      </span>
      <Stack row>
        {templates.map((template) => (
          <Button
            key={template.id}
            size="sm"
            leadingIcon={template.icon}
            onClick={() => onPick(template)}
          >
            {template.name}
          </Button>
        ))}
      </Stack>
    </Stack>
  );
}

export function AutomationDraftFoot({
  creating,
  canCreate,
  onDiscard,
  onCreate
}: {
  creating: boolean;
  canCreate: boolean;
  onDiscard: () => void;
  onCreate: () => void;
}): React.JSX.Element {
  return (
    <SurfaceFoot>
      <Button variant="quiet" onClick={onDiscard} disabled={creating}>
        Cancel
      </Button>
      <Button variant="primary" onClick={onCreate} disabled={!canCreate || creating}>
        {creating ? "Creating" : "Create"}
      </Button>
    </SurfaceFoot>
  );
}
