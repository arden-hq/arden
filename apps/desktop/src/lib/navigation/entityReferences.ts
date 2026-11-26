import {
  appDestinationBody,
  appDestinationHref,
  parseAppDestinationHref,
  type AppDestinationRef
} from "@/lib/navigation/appDestination";

export interface EntityReference {
  readonly label: string;
  readonly href: string;
  readonly kind: EntityReferenceKind;
}

export const ENTITY_REFERENCE_KIND = {
  automation: "automation",
  memory: "memory",
  task: "task",
  space: "space",
  place: "place"
} as const;
type EntityReferenceKind = (typeof ENTITY_REFERENCE_KIND)[keyof typeof ENTITY_REFERENCE_KIND];

export const PLACE_REFERENCES: readonly EntityReference[] = [
  {
    kind: "place",
    label: "Automations",
    href: appDestinationHref({ kind: "automation", automation_ref: undefined })
  },
  { kind: "place", label: "Memory", href: appDestinationHref({ kind: "memory", path: undefined }) },
  { kind: "place", label: "Usage", href: appDestinationHref({ kind: "settings", tab: "usage" }) },
  { kind: "place", label: "Skills", href: appDestinationHref({ kind: "settings", tab: "skills" }) },
  {
    kind: "place",
    label: "Integrations",
    href: appDestinationHref({ kind: "settings", tab: "integrations" })
  }
];

function referenceAddress(reference: Pick<EntityReference, "href" | "kind">): string {
  const body = appDestinationBody(reference.href);
  return decodeURIComponent(
    reference.kind === ENTITY_REFERENCE_KIND.place ? body : body.split("/").slice(1).join("/")
  );
}

export function referenceMarkdown(reference: Pick<EntityReference, "label" | "href">): string {
  const label = reference.label.replace(/[\\\[\]]/g, "\\$&").replace(/[\r\n]+/g, " ");
  return `[${label}](${reference.href})`;
}

export function entityHref(
  kind: Exclude<EntityReference["kind"], "place">,
  target: string
): string {
  switch (kind) {
    case ENTITY_REFERENCE_KIND.automation:
      return appDestinationHref({ kind, automation_ref: target });
    case ENTITY_REFERENCE_KIND.memory:
      return appDestinationHref({ kind, path: target });
    case ENTITY_REFERENCE_KIND.task:
      return appDestinationHref({ kind, item_id: target });
    case ENTITY_REFERENCE_KIND.space:
      return appDestinationHref({ kind, space_id: target });
  }
}

export interface InlineReference {
  readonly markdown: string;
  readonly label: string;
  readonly href: string;
  readonly destination: AppDestinationRef;
  readonly start: number;
  readonly end: number;
}

export function inlineReferences(text: string): InlineReference[] {
  const matches = text.matchAll(/\[((?:\\.|[^\]\\\n])*)\]\((arden:[^\s)]+)\)/g);
  return Array.from(matches).flatMap((match) => {
    const [markdown, label, href] = match;
    if (label === undefined || href === undefined) return [];
    const destination = parseAppDestinationHref(href);
    if (!destination) return [];
    return [
      {
        markdown,
        label: label.replace(/\\([\\\[\]])/g, "$1"),
        href,
        destination,
        start: match.index,
        end: match.index + markdown.length
      }
    ];
  });
}

export function referenceDetail(reference: Pick<EntityReference, "href" | "kind">): string {
  const label = REFERENCE_LABELS[reference.kind];
  return reference.kind === ENTITY_REFERENCE_KIND.memory ||
    reference.kind === ENTITY_REFERENCE_KIND.place
    ? `${label}, ${referenceAddress(reference)}`
    : label;
}

const REFERENCE_LABELS = {
  automation: "Automation",
  memory: "Memory",
  task: "Task",
  space: "Space",
  place: "Place"
};

export function filterEntityReferences(
  entries: EntityReference[],
  query: string
): EntityReference[] {
  const needle = query.toLowerCase();
  return (["space", "automation", "memory", "task", "place"] as const).flatMap((kind) =>
    entries
      .filter(
        (entry) =>
          entry.kind === kind &&
          `${REFERENCE_LABELS[kind]} ${entry.label} ${decodeURIComponent(entry.href)}`
            .toLowerCase()
            .includes(needle)
      )
      .slice(0, 8)
  );
}
