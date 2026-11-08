import { lazy, Suspense, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Analytics } from "@vercel/analytics/react";

const Landing = lazy(() => import("./Landing"));
const Inbox = lazy(() => import("./admin/Inbox"));
const Terms = lazy(() => import("./Landing").then((module) => ({ default: module.TermsPage })));
const Privacy = lazy(() => import("./Landing").then((module) => ({ default: module.PrivacyPage })));
const Faq = lazy(() => import("./Landing").then((module) => ({ default: module.FaqPage })));

function Page() {
  const path = window.location.pathname.replace(/\/+$/, "");
  if (path.startsWith("/admin")) return <Inbox />;
  if (path === "/terms") return <Terms />;
  if (path === "/privacy") return <Privacy />;
  if (path === "/faq") return <Faq />;
  return <Landing />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Suspense fallback={null}>
      <Page />
    </Suspense>
    <Analytics beforeSend={(event) => (new URL(event.url).pathname.startsWith("/admin") ? null : event)} />
  </StrictMode>,
);
