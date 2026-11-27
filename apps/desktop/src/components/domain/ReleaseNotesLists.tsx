import "@/components/layout/release-notes.css";
export function ReleaseNotesLists({
  notes
}: {
  readonly notes: { readonly new: readonly string[]; readonly fixed: readonly string[] };
}): React.JSX.Element {
  const sections = [
    { name: "New", items: notes.new },
    { name: "Fixed", items: notes.fixed }
  ].filter((section) => section.items.length > 0);
  return (
    <div className="grid gap-2">
      {sections.map((section) => (
        <section key={section.name}>
          <h3 className="my-0 text-muted [font:var(--type-meta)] font-medium">{section.name}</h3>
          <ul className="mt-1 mb-0 mx-0 p-0 list-none grid gap-1.5">
            {section.items.map((item) => (
              <li
                key={item}
                className="relative pl-3.5 text-ink-soft font-normal text-sm leading-5 text-pretty before:content-[''] before:absolute before:left-0.5 before:top-2.25 before:size-1 before:rounded-full before:bg-muted"
              >
                {item}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
