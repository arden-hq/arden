import "@fontsource-variable/newsreader/opsz.css";
import "@fontsource-variable/newsreader/opsz-italic.css";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import { App } from "./App";
import "./landing.css";

const FACES = ['400 1em "Newsreader Variable"', 'italic 380 1em "Newsreader Variable"', '400 1em "Geist Variable"'];
void Promise.race([
  Promise.all(FACES.map((face) => document.fonts.load(face, "Everything"))).catch(() => undefined),
  new Promise((resolve) => setTimeout(resolve, 1200)),
]).then(() => document.documentElement.classList.add("type-ready"));

export { Privacy as PrivacyPage, Terms as TermsPage } from "./legal";
export { Faq as FaqPage } from "./Faq";

export default function Landing() {
  return <App />;
}
