import { useEffect } from "react";
import { Footer, Header } from "./chrome";
import { CONTACT, X_HANDLE, X_URL } from "./site";

const QUESTIONS: ReadonlyArray<{ q: string; a: React.ReactNode }> = [
  {
    q: "What is Arden?",
    a: (
      <>
        A personal assistant that runs on your own Mac. It takes on real work in your files, apps and
        accounts, remembers what you’re in the middle of, and keeps going while you’re away.
      </>
    ),
  },
  {
    q: "What can it do?",
    a: (
      <>
        It reads and writes files, runs commands, uses a browser, searches the web and controls Mac
        apps. It works in your Google account (Gmail, Calendar, Drive and Docs) and in other services
        you connect. It can also run a task on a schedule.
      </>
    ),
  },
  {
    q: "What does “picks up where you left off” mean?",
    a: (
      <>
        Arden holds on to what you’re in the middle of, so you don’t have to. Come back to a chat after
        a few days and it tells you what changed. Mention something from last week and it can find the
        conversation. Work you handed off keeps going while you’re away, and picks up again after a
        restart.
      </>
    ),
  },
  {
    q: "What does it cost?",
    a: (
      <>
        Nothing right now. Arden uses the ChatGPT plan you already have, and any plan works.
      </>
    ),
  },
  {
    q: "What do I need?",
    a: (
      <>
        A Mac and your ChatGPT plan. Arden runs on Apple Silicon Macs with macOS 14 or later.
      </>
    ),
  },
  {
    q: "Where does my data go?",
    a: (
      <>
        This version of Arden runs entirely on your Mac. Your chats, memory and files stay there, and
        nothing is sent to us unless you choose to send a bug report. Requests to the model go to OpenAI
        through your own ChatGPT account, and connected services get only what a task needs. The{" "}
        <a href="/privacy">Privacy Policy</a> lists everything that leaves your Mac.
      </>
    ),
  },
  {
    q: "Will it act without asking?",
    a: (
      <>
        Only as much as you allow. Each chat can ask every time, ask only when it’s unsure, or never
        ask.
      </>
    ),
  },
  {
    q: "Which models can it use?",
    a: (
      <>
        For now, the models in your ChatGPT plan. Support for other models and subscriptions, including
        models that run on your own Mac, is on the way.
      </>
    ),
  },
  {
    q: "Windows or Linux?",
    a: (
      <>
        Not yet. Arden is Mac-only for now.
      </>
    ),
  },
  {
    q: "What’s next?",
    a: (
      <>
        An optional Arden cloud, with more models and plans to choose from. The local version stays: you
        can keep everything on your Mac. We’re also adding more built-in connections to the apps you use.
      </>
    ),
  },
  {
    q: "Anything else?",
    a: (
      <>
        Write to us about anything: a question, an idea, something you’d want Arden to do. Email{" "}
        <a href={`mailto:${CONTACT}`}>{CONTACT}</a>, or message Timur, who makes Arden, on X at{" "}
        <a href={X_URL} target="_blank" rel="noopener noreferrer">@{X_HANDLE}</a>.
      </>
    ),
  },
];

export function Faq() {
  useEffect(() => {
    document.title = "FAQ — Arden";
  }, []);
  return (
    <>
      <Header />
      <main className="legal faq">
        <h1>Frequently asked questions</h1>
        <p className="lead">
          Arden is a personal assistant that runs on your Mac.{" "}
          Your chats, memory and files stay on your Mac, and it runs on your own ChatGPT plan.
        </p>
        {QUESTIONS.map(({ q, a }) => (
          <section key={q}>
            <h2>{q}</h2>
            <p>{a}</p>
          </section>
        ))}
      </main>
      <Footer />
    </>
  );
}
