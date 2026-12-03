# ReliefCheck

Team 5's disaster relief evidence app for the Valencia DANA floods and Hurricane Melissa in Jamaica. The starter connects a React frontend to an Express API through a shared TypeScript contract.

## Get running

Install [Node.js 24 LTS](https://nodejs.org/en/download/) at version 24.22.2 or a later 24.x patch. Clone [the team repo](https://github.com/jaysonndungu/ReliefCheck), open a terminal in that folder, and run the setup command.

```sh
npm run setup
```

Open [localhost:5173](http://localhost:5173). The page should show **API connected**. Setup installs the locked dependencies and starts the web app and API. It works without an `.env`, database, Docker, or Gemini key. Use Ctrl+C to stop both servers. For later sessions run `npm run dev`. On Windows, use `npm.cmd run setup` if PowerShell blocks `npm.ps1`.

If port 5173 is occupied, free it and rerun setup. If port 3000 is occupied, copy `.env.example` to `.env`, set `PORT` to a free port, and restart. Keep server credentials in the ignored root `.env` or hosting secrets.

## Where to work

| Path | Responsibility |
| --- | --- |
| `apps/web` | React UI, Vite dev server and same-origin API calls |
| `apps/api` | Express API under `/api/v1` and production UI serving |
| `packages/contracts` | Shared Zod schemas and API paths |
| [ai.md](ai.md) | Story ownership, architecture, evidence rules and release checklist |
| [US05 source inventory](docs/us05-source-inventory.md) | Source candidates and review notes for both disasters |
| [US05 and US07 workflow](docs/us05-us07.md) | Manifest updates, preprocessing, tests, and the US06 adapter interface |

Run `npm run build` to type-check and build all three workspaces before opening a PR. To verify the production layout, stop the dev servers, run `npm run build` then `npm start`, and open [localhost:3000](http://localhost:3000). Both modes expose `GET /api/v1/health/live`.

## Hosted access (US01)

| Endpoint | Behavior |
| --- | --- |
| `GET /api/v1/health/live` | `200` while the process runs |
| `GET /api/v1/health/ready` | `200` only when the database answers and a reviewed release is active. Otherwise `503` with `DATABASE_UNCONFIGURED`, `DATABASE_UNAVAILABLE` or `CORPUS_UNAVAILABLE` |
| `GET /api/v1/admin/me` | Protected test endpoint. Needs a Supabase staff JWT and an enabled `relief.staff_roles` row: `401` without a valid token, `403` without a role, `503` when auth isn't configured |

```sh
npm run api:test      # API tests (node:test)
npm run check:bundle  # fails if a secret reaches apps/web/dist (run after build)
```

The active deployment uses the web/API services in `vercel.json` and Supabase. `render.yaml` remains an alternative blueprint. [The operations handoff](docs/remaining-stories-handoff.md) records current setup, migrations, validation and acceptance gaps. [The hosting runbook](docs/runbook.md) retains the original setup procedure. Local startup without credentials shows unavailable evidence states and does not substitute sample evidence.

Staff administrators can view Performance, Usage logs, Dataset and Recovery from the website. Provider calls require verified quota configuration and database-backed admission. See [evaluation instructions](evals/README.md) before running measured accuracy evaluation.
