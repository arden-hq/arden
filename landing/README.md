# Landing

The site at fromarden.com. It uses Vite, React 19 and TypeScript, like the desktop app. It also holds the serverless functions for downloads and feedback.

```bash
cd landing
bun install
bun run dev        # http://127.0.0.1:4173
bun run build      # static output in dist/
bun run typecheck
```

## Layout

| Path | What it holds |
| --- | --- |
| `src/` | The site (`App.tsx` is the one-screen home page; FAQ, legal pages, `admin/` feedback inbox) |
| `api/`, `lib/` | Vercel functions: `download`, `feedback`, `admin-feedback`, `health` |
| `test/` | Tests for the functions (`bun run test`) |
| `supabase/` | SQL and notes for the feedback receiver. See `supabase/README.md` |
| `vercel.json` | Rewrites and headers |

## Deploying

A push to `main` that changes `landing/` deploys to fromarden.com. The job is `.github/workflows/landing-deploy.yml`; it can also be started by hand from the Actions tab.

GitHub builds the site and uploads the result to the `arden-website` project in Vercel. Vercel's own Git link is not used: the Vercel team is on Hobby, and Hobby cannot deploy from a private repository in a GitHub organization. The job needs one repository secret, `VERCEL_TOKEN`.

### When a deploy fails with "Resource provisioning failed"

The Supabase project `arden-feedback` is paused. Supabase may pause a free project that shows low activity in a 7-day period, and Vercel then refuses every deploy. The job log shows no reason; the deployment in Vercel does.

1. Vercel → Storage → `arden-feedback` → Open in Supabase → Resume project.
2. Run the Landing deploy job again.

The Landing health job (`.github/workflows/landing-health.yml`) guards against this. Once a day it calls `/api/health`, which reads one row from the database. That keeps the project active, and the job fails if the database does not answer.
