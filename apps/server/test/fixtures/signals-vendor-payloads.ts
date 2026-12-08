export const GITLAB_BASELINE_TODOS = [
  {
    id: 501,
    action_name: "assigned",
    target_type: "MergeRequest",
    target_url: "https://gitlab.com/acme/api/-/merge_requests/18",
    body: "Old MR before baseline",
    state: "pending",
    created_at: "2026-12-07T09:00:00.000Z",
    project: { path_with_namespace: "acme/api" },
    author: { name: "Devon", username: "devon" },
    target: { iid: 18, title: "Refactor auth middleware" }
  }
] as const

export const GITLAB_POLL_TODOS = [
  {
    id: 503,
    action_name: "review_requested",
    target_type: "MergeRequest",
    target_url: "https://gitlab.com/acme/api/-/merge_requests/22",
    body: "Please review Stripe webhook handler",
    state: "pending",
    created_at: "2026-12-07T09:10:00.000Z",
    project: { path_with_namespace: "acme/api" },
    author: { name: "Maya Patel", username: "mpatel" },
    target: {
      iid: 22,
      title: "Add Stripe dispute handling",
      web_url: "https://gitlab.com/acme/api/-/merge_requests/22"
    }
  },
  {
    id: 502,
    action_name: "build_failed",
    target_type: "MergeRequest",
    target_url: "https://gitlab.com/acme/api/-/merge_requests/19",
    body: "Pipeline #9941 failed on main",
    state: "pending",
    created_at: "2026-12-07T09:00:00.000Z",
    project: { path_with_namespace: "acme/api" },
    author: { name: "GitLab CI", username: "gitlab-ci" },
    target: { iid: 19, title: "Upgrade Postgres driver" }
  },
  ...GITLAB_BASELINE_TODOS
] as const

export const SENTRY_ORGS = [{ slug: "acme-prod", name: "Acme Prod" }] as const

export const SENTRY_BASELINE_ISSUES = [
  {
    id: "9001",
    shortId: "API-100",
    title: "TimeoutError: Redis pool exhausted",
    culprit: "src/cache/redis.ts",
    permalink: "https://acme-prod.sentry.io/issues/9001/",
    level: "error",
    status: "unresolved",
    count: "14",
    userCount: 3,
    firstSeen: "2026-12-07T08:00:00.000Z",
    lastSeen: "2026-12-07T10:00:00.000Z",
    project: { id: "1", slug: "backend-api", name: "Backend API" }
  }
] as const

export const SENTRY_POLL_ISSUES = [
  {
    id: "9002",
    shortId: "API-101",
    title: "TypeError: Cannot read properties of undefined (reading 'customer')",
    culprit: "src/billing/checkout.ts",
    permalink: "https://acme-prod.sentry.io/issues/9002/",
    level: "fatal",
    status: "unresolved",
    count: "42",
    userCount: 19,
    firstSeen: "2026-12-07T10:04:00.000Z",
    lastSeen: "2026-12-07T10:05:00.000Z",
    project: { id: "1", slug: "backend-api", name: "Backend API" },
    metadata: { type: "TypeError", value: "Cannot read properties of undefined" }
  },
  ...SENTRY_BASELINE_ISSUES
] as const

export const VERCEL_T0 = 1_765_100_000_000
export const VERCEL_T1 = 1_765_100_120_000
export const VERCEL_T2 = 1_765_100_240_000

export const VERCEL_BASELINE_RESPONSE = {
  deployments: [
    {
      uid: "dpl_old",
      name: "arden-web",
      url: "arden-web-old.vercel.app",
      inspectorUrl: "https://vercel.com/acme/arden-web/dpl_old",
      state: "READY",
      target: "production",
      created: VERCEL_T0 - 10_000,
      ready: VERCEL_T0
    }
  ]
} as const

export const VERCEL_POLL_RESPONSE = {
  deployments: [
    {
      uid: "dpl_building",
      name: "arden-web",
      url: "arden-web-wip.vercel.app",
      state: "BUILDING",
      target: "preview",
      created: VERCEL_T2 + 10_000
    },
    {
      uid: "dpl_err",
      name: "arden-web",
      url: "arden-web-err.vercel.app",
      inspectorUrl: "https://vercel.com/acme/arden-web/dpl_err",
      state: "ERROR",
      target: "production",
      created: VERCEL_T2,
      creator: { username: "alex" },
      meta: { githubCommitRef: "main", githubCommitMessage: "Fix hydration" }
    },
    {
      uid: "dpl_ready",
      name: "arden-docs",
      url: "arden-docs-abc.vercel.app",
      inspectorUrl: "https://vercel.com/acme/arden-docs/dpl_ready",
      state: "READY",
      target: "preview",
      created: VERCEL_T1 - 5_000,
      ready: VERCEL_T1,
      meta: { githubCommitRef: "docs/events" }
    },
    ...VERCEL_BASELINE_RESPONSE.deployments
  ]
} as const

export const STRIPE_U0 = 1_765_100_000
export const STRIPE_U1 = 1_765_100_180
export const STRIPE_U2 = 1_765_100_240

export const STRIPE_BASELINE_RESPONSE = {
  data: [
    {
      id: "evt_000",
      type: "checkout.session.completed",
      created: STRIPE_U0,
      livemode: true,
      data: { object: { id: "cs_000", amount_total: 2900, currency: "usd" } }
    }
  ],
  has_more: false
} as const

export const STRIPE_POLL_RESPONSE = {
  data: [
    {
      id: "evt_dispute_2",
      type: "charge.dispute.created",
      created: STRIPE_U2,
      livemode: true,
      data: {
        object: {
          id: "dp_991",
          amount: 19900,
          currency: "usd",
          reason: "fraudulent"
        }
      }
    },
    {
      id: "evt_pi_fail_1",
      type: "payment_intent.payment_failed",
      created: STRIPE_U1,
      livemode: true,
      data: {
        object: {
          id: "pi_881",
          amount: 4900,
          currency: "usd",
          receipt_email: "buyer@example.com",
          last_payment_error: { message: "Your card was declined." }
        }
      }
    },
    {
      id: "evt_ignored_noise",
      type: "charge.updated",
      created: STRIPE_U2 + 5,
      livemode: true,
      data: { object: { id: "ch_noise" } }
    }
  ],
  has_more: false
} as const

export const GITHUB_POLL_NOTIFICATIONS = [
  {
    id: "99123",
    reason: "review_requested",
    updated_at: "2026-12-07T09:30:00.000Z",
    subject: {
      title: "Ship unified signal adapters",
      url: "https://api.github.com/repos/arden-hq/arden/pulls/412",
      type: "PullRequest"
    },
    repository: { full_name: "arden-hq/arden" }
  }
] as const

export const LINEAR_POLL_RESPONSE = {
  data: {
    notifications: {
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: [
        {
          id: "ln_99",
          type: "issueAssignedToYou",
          updatedAt: "2026-12-07T09:35:00.000Z",
          actor: { name: "Jordan", displayName: "Jordan Kim" },
          issue: {
            identifier: "ENG-88",
            title: "Verify Sentry alert pipeline",
            url: "https://linear.app/acme/issue/ENG-88",
            team: { name: "Platform" },
            state: { name: "Todo" }
          }
        }
      ]
    }
  }
} as const
