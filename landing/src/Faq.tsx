import { useEffect } from "react";
import { Footer, Header } from "./chrome";
import { CONTACT, X_HANDLE, X_URL } from "./site";

const QUESTIONS: ReadonlyArray<{ q: string; a: React.ReactNode }> = [
  {
    q: "What is Arden?",
    a: (
      <>
        A personal assistant on your Mac. It remembers what you’re in the middle of, does the work
        across your mail, calendar and the web, and brings back only what needs you.
      </>
    ),
  },
  {
    q: "What does “keeps your thread” mean?",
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
        Nothing right now. Arden uses the ChatGPT plan you already have — any plan works.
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
  },  {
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
          Arden is a personal assistant that lives on your Mac.{" "}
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
