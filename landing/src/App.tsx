import { Footer, Header } from "./chrome";
import { DemoStage, type Moment } from "./demo/DemoStage";
import { DOWNLOAD } from "./site";
import { Headline } from "./Headline";
import { LeafLight } from "./LeafLight";
import { PoweredBy } from "./PoweredBy";
import { useLatestVersion } from "./useLatestVersion";

const WORK: readonly Moment[] = [
  {
    scene: "space",
    title: "Finished work waits on its space",
    detail: "Each part of your life gets its own space. When a task is done, the result is there to read, like the two new charges on September’s card statement.",
  },
  {
    scene: "hand",
    title: "Hand it whatever is on screen",
    detail: "Press ⇧ and both ⌘ keys. Arden files the screenshot in the chat it belongs to and starts on it, even while you are in another one.",
  },
  {
    scene: "restart",
    title: "Updates don’t stop the work",
    detail: "Arden can restart to update in the middle of a task. When it comes back, the task picks up at the step it was on.",
  },
  {
    scene: "home",
    title: "A short letter, twice a day",
    detail: "Home tells you what happened since you last looked and what is waiting on you.",
  },
];

const THREAD: readonly Moment[] = [
  {
    scene: "refs",
    title: "It remembers what you decided",
    detail: "Ask about something from months ago. Arden finds the chat where you settled it and links to it.",
  },
  {
    scene: "thread",
    title: "New topics get their own chat",
    detail: "When a conversation turns to something else, Arden offers to move it into a chat of its own, with the context it needs.",
  },
  {
    scene: "auto",
    title: "It checks things on a schedule",
    detail: "Every morning it reads your mail for new bills and adds each one to your to-dos.",
  },
  {
    scene: "agents",
    title: "Big asks run in parallel",
    detail: "Arden splits the work across agents, lets you look in on each one, and answers once they report back.",
  },
];

export function App() {
  const version = useLatestVersion();
  return (
    <>
      <div className="screen">
        <LeafLight />
        <Header />
        <main className="center">
          <Headline />
          <p className="line">A personal assistant on your Mac that keeps your thread.</p>
          <a className="btn" href={DOWNLOAD}>
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
            </svg>
            Download for Mac
            {version && <span className="btn-version">{version}</span>}
          </a>
          <p className="facts">
            <span>Apple Silicon, macOS 14+</span>
            <span>
              iPhone <em className="soon">soon</em>
            </span>
          </p>
        </main>
      </div>

      <DemoStage
        label="What Arden does while you’re away"
        title={
          <>
            It works <em>while you’re away.</em>
          </>
        }
        moments={WORK}
      />

      <DemoStage
        label="Arden keeps your thread"
        moments={THREAD}
        title={
          <>
            It keeps <em>your thread.</em>
          </>
        }
        flip
        lazy
      />

      <section className="section-local">
        <h2 className="section-head">
          Not another <em>cloud agent.</em>
        </h2>
        <div className="facts-list">
          <p>
            <b>On your Mac.</b> Your files, logins and memory stay there.
          </p>
          <p>
            <b>On your ChatGPT plan.</b> Arden itself is free.
          </p>
          <p>
            <b>iPhone, soon.</b> Through a private, encrypted relay.
          </p>
        </div>
      </section>

      <PoweredBy />

      <Footer />
    </>
  );
}
