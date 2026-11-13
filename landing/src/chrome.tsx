import { CONTACT, ENGINE_REPO } from "./site";

/** Sub-pages only: the name is the way back to the home page. */
export function Header() {
  return (
    <header className="top">
      <a className="wordmark" href="/">
        Arden
      </a>
    </header>
  );
}

export function Footer() {
  return (
    <footer className="bottom">
      <span>©&nbsp;2026 Arden</span>
      <a href={ENGINE_REPO}>GitHub</a>
      <a href="/faq">FAQ</a>
      <a href="/privacy">Privacy</a>
      <a href="/terms">Terms</a>
      <a href={`mailto:${CONTACT}`}>Contact</a>
    </footer>
  );
}
