import { CONTACT } from "./site";

export function Header() {
  return (
    <header className="top">
      <a className="wordmark light-clear" href="/">
        Arden
      </a>
    </header>
  );
}

export function Footer() {
  return (
    <footer className="bottom">
      <span>© 2026 Intention</span>
      <nav>
        <a href="/faq">FAQ</a>
        <a href="/privacy">Privacy</a>
        <a href="/terms">Terms</a>
        <a href={`mailto:${CONTACT}`}>Contact</a>
      </nav>
    </footer>
  );
}
