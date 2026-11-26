import { Button } from "@/components/ui/Button";
import { SurfaceFoot } from "@/components/layout/Layout";
import { TEMPLATES } from "@/features/automations/lib/templates";

export function AutomationTemplates({
  templates,
  onPick
}: {
  templates: typeof TEMPLATES;
  onPick: (template: (typeof TEMPLATES)[number]) => void;
}): React.JSX.Element {
  return (
    <div className="automation-detail__templates">
      <span>Start with a template</span>
      <div>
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
      </div>
    </div>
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
