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
    <div className="release-notes">
      {sections.map((section) => (
        <section key={section.name} className="release-notes__section">
          <h3>{section.name}</h3>
          <ul>
            {section.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
