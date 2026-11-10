# Daily

A personal tracker for your projects, tasks and daily activities, in the spirit of monday.com:
boards with colored statuses and priorities, percentages everywhere, a Today page to plan the
day and log time, routines, and a dashboard.

## What it does

- **Projects** are boards split into groups (sections). Every task has a status, priority,
  owner (the person responsible), progress %, start and due dates, subtasks, notes, tags and an
  estimate. Use the **Table** view (drag rows by the handle to reorder them or move them between
  groups) or the **Kanban** view (drag cards between statuses).
- **Percentages**: set a task's progress with its slider, or by checking off its subtasks. Done
  always means 100%, and reaching 100% marks the task done. A project's progress is the average
  of its tasks, or a number you set by hand.
- **Today**: plan the day (new tasks or existing ones), see what is overdue and due, log time
  with the form or the timer in the top bar, check off routines, and keep notes for the day. The
  arrows go to other days.
- **My work**: every open task across projects, grouped by due date, project, status, priority
  or owner.
- **Home**: the week's numbers, project progress, time logged over 14 days, open tasks by status
  and time per project.
- **Settings**: rename statuses and priorities and pick their colors, the people tasks can
  belong to, week start, daily time goal, routines, export and import, light or dark theme.
- **Search** tasks and projects with Ctrl+K.

## Run it on your computer

You need Node.js 24.

- **Windows:** double-click `start.cmd`. The first time it installs the dependencies; each time it
  builds the app, starts it at http://localhost:4400 and opens your browser. Keep the window
  open while you use it.
- **Any system:** `npm install`, then `npm run dev` for development with hot reload, or
  `npm run build` followed by `npm start`.

Your data is saved in `data/db.json`, with a daily copy in `data/backups/` (the last 14 days are
kept). `data/` is in `.gitignore`, so it never goes to GitHub. Locally there is no sign-in, and
the server only answers on this computer. Optional settings go in a `.env` file; see
`.env.example`.

## Deploy to Vercel

Vercel never builds from Git (`vercel.json` turns that off).
[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) runs the type check and the
tests, builds on the GitHub runner and uploads the prebuilt output. Pushes to `main` go to
production; pull requests from this repository get a preview.

On Vercel there is no disk to keep a file on, so the app stores its data in Postgres. And
because the site is on the internet, it asks for a password.

### One-time setup

1. **GitHub:** create a repository and push this folder to its `main` branch.
2. **Vercel project:** create one in the dashboard (Add New > Project; importing the GitHub
   repository is fine, since `vercel.json` keeps Git deployments off), or run `npx vercel link`
   in this folder.
3. **Database:** in the Vercel project, open Storage > Create Database > Neon (Postgres) and
   connect it to the Production and Preview environments. That sets `DATABASE_URL`; the app
   creates its table on first use. Neon can give each preview its own database branch, which
   keeps previews away from your real data.
4. **Sign-in:** in the project's Settings > Environment Variables, add for Production and Preview:
   - `APP_PASSWORD`: the password you will sign in with, at least 12 characters.
   - `SESSION_SECRET`: a random string of at least 32 characters that signs the sign-in cookie.
     Generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

   Changing `APP_PASSWORD` later signs every device out.
5. **GitHub secrets:** in the repository's Settings > Secrets and variables > Actions, add:
   - `VERCEL_TOKEN`: Vercel > Account Settings > Tokens; create one with the scope Full Account.
   - `VERCEL_ORG_ID`: Team Settings > General > Team ID (starts with `team_`; personal accounts
     have one too).
   - `VERCEL_PROJECT_ID`: the project's Settings > General > Project ID (starts with `prj_`).
6. **Deploy:** push to `main`, or run the workflow from the Actions tab. The deploy job's summary
   shows the URL.

If a secret is wrong, the workflow says which one and how to fix it. It also warns when
`DATABASE_URL`, `APP_PASSWORD` or `SESSION_SECRET` is missing for the environment it deploys
to; without them the site shows a setup message instead of your data.

### Moving your local data to Vercel

Use Settings > Export on your computer, then Settings > Import on the deployed site. Vercel
accepts requests of up to 4.5 MB, which holds years of entries for one person.

## How it is built

```
src/              React app (TypeScript)
  pages/          Home, Today, My work, Projects, Board, Settings, Login
  components/     Shared controls, task drawer, dialogs, charts
  lib/            Dates, colors, task and progress rules, the data format
  actions.ts      Every change: updates the screen at once, then saves in the background
server/           Express API, used both locally and on Vercel
  storage/        JSON file (local) and Postgres (Vercel) storage
  auth.js         Password sign-in with a signed cookie
api/index.js      The Vercel serverless function
vercel.json       Vercel build settings, /api routing and security headers
```

| Command             | What it does                                                        |
| ------------------- | ------------------------------------------------------------------- |
| `npm run dev`       | Development server with hot reload at http://localhost:4400         |
| `npm run build`     | Type-check and build the web app into `dist/`                       |
| `npm start`         | Serve the built app (what `start.cmd` runs)                         |
| `npm test`          | API, sign-in, Postgres storage (on PGlite) and progress-rule tests  |
| `npm run typecheck` | TypeScript check                                                    |

| Variable         | Meaning                                                                 |
| ---------------- | ----------------------------------------------------------------------- |
| `DATABASE_URL`   | Postgres connection string (`POSTGRES_URL` also works). Without it, `data/db.json` is used; on Vercel it is required |
| `APP_PASSWORD`   | Turns on sign-in; required on Vercel                                    |
| `SESSION_SECRET` | Signs the sign-in cookie; required on Vercel                            |
| `PORT`           | Local port, 4400 by default                                             |
| `HOST`           | `127.0.0.1` by default (this computer only); `0.0.0.0` opens it to your network, so set `APP_PASSWORD` too |
| `DAILY_DATA_DIR` | Where to keep `db.json` locally, `data/` by default                     |
