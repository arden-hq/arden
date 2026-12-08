import type { SignalSource } from "@arden-hq/protocol/signals"
import type { SignalSourceAdapter } from "./adapter.js"
import { calendarSignalAdapter } from "./adapters/calendar.js"
import { githubSignalAdapter } from "./adapters/github.js"
import { gitlabSignalAdapter } from "./adapters/gitlab.js"
import { gmailSignalAdapter } from "./adapters/gmail.js"
import { imessageSignalAdapter } from "./adapters/imessage.js"
import { linearSignalAdapter } from "./adapters/linear.js"
import { sentrySignalAdapter } from "./adapters/sentry.js"
import { stripeSignalAdapter } from "./adapters/stripe.js"
import { vercelSignalAdapter } from "./adapters/vercel.js"

export const SIGNAL_ADAPTERS: { readonly [S in SignalSource]: SignalSourceAdapter<S> } = {
  gmail: gmailSignalAdapter,
  calendar: calendarSignalAdapter,
  github: githubSignalAdapter,
  gitlab: gitlabSignalAdapter,
  linear: linearSignalAdapter,
  sentry: sentrySignalAdapter,
  vercel: vercelSignalAdapter,
  stripe: stripeSignalAdapter,
  imessage: imessageSignalAdapter
}

export const signalAdapter = <S extends SignalSource>(source: S): SignalSourceAdapter<S> =>
  SIGNAL_ADAPTERS[source]
