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
| `src/demo/` | The demo stage and the Mac around the app window |
| `demo/window.html`, `src/demo/player/` | The Arden window page and the player that plays the steps |
| `api/`, `lib/` | Vercel functions: `download`, `feedback`, `admin-feedback`, `bug-agent`, `health` |
| `test/` | Tests for the functions (`bun run test`) |
| `public/demo/` | Packed demo data: frames, the app CSS, loader sprites, icons, screenshots |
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

## The demos

The home page does not show the demos since 2026-11-13 (it is one screen). The code and data below are kept but unused.

The two demo stages play clips recorded earlier from the real app. Each frame is the DOM of the desktop app's `<App/>`, shown with the app's built stylesheet.

- `src/demo/DemoStage.tsx` shows a row of moments over a Mac. The Mac plays them in turn until the visitor picks one.
- `src/demo/mac/` draws the Mac: menu bar, Dock, Mail window, the hand-off note and the camera. `MacController` implements `MacBridge` (`src/demo/bridge.ts`).
- The director in `src/demo/player/` plays steps in order. It knows no scene by name. The view morphs between frames.
- Each frame after the first in a scene is a patch to the one before it, in `public/demo/frames.json`.

### Updating the demos

Run these three commands in order. The first records the scenes into `landing/.capture/`. The second builds the app stylesheet. The third packs both into `public/demo/`.

```bash
cd apps/desktop && node demo/capture.mjs
cd apps/desktop && bunx vite build
cd landing && node scripts/pack-demo.mjs
```

`node demo/capture.mjs refs hand` records only those scenes.

`scripts/invoice-mail.html` renders the screenshot in the hand-off scene (add `?dark` for dark mode).
