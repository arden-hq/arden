/** The companies whose work Arden runs on. OpenAI's mark is theirs to
 *  authorise (openai.com/brand), so it stands as its name alone. */
const PARTNERS = [
  { name: "OpenAI", href: "https://openai.com" },
  { name: "Cua", logo: "cua", href: "https://cua.ai" },
  { name: "Effect", logo: "effect", href: "https://effect.website" },
  { name: "OpenUI", logo: "openui", href: "https://www.openui.com" },
] as const;

export function PoweredBy() {
  return (
    <section className="powered" aria-label="Powered by">
      <p className="powered__label">Powered by</p>
      <ul className="powered__list">
        {PARTNERS.map((p) => (
          <li key={p.name}>
            <a href={p.href}>
              {"logo" in p && <span className="powered__mark" style={{ maskImage: `url(/powered/${p.logo}.svg)` }} aria-hidden="true" />}
              {p.name}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
