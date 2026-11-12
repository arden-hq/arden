import {
  appDestinationBody,
  appDestinationHref,
  parseAppDestinationHref,
  type AppDestinationRef
} from "@/lib/navigation/appDestination";

export interface EntityReference {
  readonly label: string;
  readonly href: string;
  readonly kind: "automation" | "memory" | "task" | "space" | "place";
}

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
  return decodeURIComponent(reference.kind === "place" ? body : body.split("/").slice(1).join("/"));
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
    case "automation":
      return appDestinationHref({ kind, automation_ref: target });
    case "memory":
      return appDestinationHref({ kind, path: target });
    case "task":
      return appDestinationHref({ kind, item_id: target });
    case "space":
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

/** What a picker row says after a reference's name: its kind, then its address
 *  when a person can read it. A memory page and a place have a path; a task, a
 *  Space and an automation have an id, which is left out. */
export function referenceDetail(reference: Pick<EntityReference, "href" | "kind">): string {
  const label = REFERENCE_LABELS[reference.kind];
  return reference.kind === "memory" || reference.kind === "place"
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
