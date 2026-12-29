# Daily

A tracker for projects, tasks and daily activities, in the spirit of monday.com: boards with
colored statuses and priorities, automations, percentages everywhere, and a Today page to plan
the day. Use it alone on your computer, or online with an account for each person.

## What it does

- **Projects** are boards split into groups. Every task has a status, priority, owner, progress %,
  start and due dates, subtasks, notes, tags and an estimate. Use the **Table** view (drag rows by
  the handle) or the **Kanban** view (drag cards between statuses).
- **Subtasks** have their own status and due date. Ticking one sets it to "Done", and finishing them
  moves the task's progress along. Dated ones also show on Today, on Home and in the daily reminder,
  and on a board the subtask count turns red when one is overdue.
- **Updates**: write down what happens on a task as the work goes on. They stand below its notes with
  who wrote them and when, newest first. The task's owner hears about what others write, and `@name`
  notifies someone else.
- **Find and change many tasks at once**: filter by status, priority, owner, tag or due date, sort
  by any column, tick tasks (Shift+click for a range) and change them together. **My work** has the
  tasks of all projects, grouped by due date, project, status, priority, owner or tag; one with
  several tags is under each of them. A filter can be saved as a **view** in the sidebar, together
  with the grouping.
- **Review** (`G V`, or from Home and My work): goes through open tasks that nothing happened on for
  14 days, one at a time and the longest untouched first, so those without a due date aren't
  forgotten. Keep a task as it is, plan it for today, give it a due date or another status, finish it
  or delete it; on a computer each of these has a key. What you keep comes back after 30 days. Tasks
  that are planned or due today or later are left out.
- **Quick add** (`N`): write a task in one line, like
  `Renew certificate friday !high #security @ana ~2h`. Also `every monday` and `/project`.
- **Automations**: "when this happens, do that" rules per project or for all of them. For example,
  move finished tasks to another group, notify the owner when a task gets stuck, or create a task
  every Monday. See [below](#automations).
- **Notifications** about tasks others give you, changes to yours, updates on yours or that mention
  you, what is due, and automations; on request also from the browser while Daily is closed.
- **Repeating tasks**: finishing one creates the next, with its new due date. The dates of its
  subtasks move along.
- **Today**: plan the day, with what is overdue, what was left from earlier days, and suggestions;
  log time with the form or the timer, check off routines, and keep notes for the day. A timer that
  ran for more than 12 hours asks how long you really worked.
- **Report**: what was done in a week or month, what is in progress and what is due, by project or
  by person, with the updates from that time under their tasks, ready to paste into an email.
- **Undo** (`Ctrl+Z`) for every change, including what an automation did because of it.
- **Search and commands** with `Ctrl+K`, also in notes and updates. `?` lists the keyboard shortcuts.
- **Works offline**: changes are kept in the browser until the server has them. On a phone, add
  Daily to the home screen to use it like an app.

## Run it on your computer

You need Node.js 24.

- **Windows:** double-click `start.cmd`. The first time it installs the dependencies; each time it
  builds the app, starts it at http://localhost:4400 and opens your browser. Keep the window
  open while you use it.
- **Any system:** `npm install`, then `npm run dev` for development with hot reload, or
  `npm run build` followed by `npm start`.

Your data is saved in `data/db.json`, with a copy in `data/backups/` from the start of each day you
change something (the last 14 are kept). `data/` is in `.gitignore`, so it never goes to GitHub.
There is one user and no sign-in, and the server only answers on this computer.

To look around without touching your data, run `npm run demo` (made-up projects, port 4410) or
`npm run demo:team` (three people sharing them, port 4411; it prints how to sign in).

## Publish it on Vercel

Online, the data is in a Postgres database and everyone signs in with their own account.

Vercel never builds from Git (`vercel.json` turns that off).
[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) runs the type check and the tests,
builds on the GitHub runner and uploads the prebuilt output. Pushes to `main` go to production;
pull requests from this repository get a preview.

### One-time setup

1. **GitHub:** create a repository and push this folder to its `main` branch.
2. **Vercel project:** create one in the dashboard (Add New > Project; importing the GitHub
   repository is fine, since `vercel.json` keeps Git deployments off), or run `npx vercel link`
   in this folder.
3. **Database:** in the Vercel project, open Storage > Create Database > Neon (Postgres) and
   connect it to the Production and Preview environments. That sets `DATABASE_URL`; the app
   creates its tables on first use. Neon can give each preview its own database branch, which
   keeps previews away from your real data.
4. **Files on tasks** (optional): in the same place, create a Blob store, choose **Private** (that
   can't be changed later), and connect it to Production. Without one, everything else works.
5. **Two secrets:** in the project's Settings > Environment Variables, add for Production (and
   Preview, if you use previews):
   - `SETUP_CODE`: any text of at least 12 characters. You type it once, to create the first
     account, so that nobody else can do that before you. A code works only once.
   - `CRON_SECRET`: a random text that lets Vercel's daily job in. Generate one with
     `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`.
6. **GitHub secrets:** in the repository's Settings > Secrets and variables > Actions, add:
   - `VERCEL_TOKEN`: Vercel > Account Settings > Tokens; create one with the scope Full Account.
   - `VERCEL_ORG_ID`: Team Settings > General > Team ID (starts with `team_`; personal accounts
     have one too).
   - `VERCEL_PROJECT_ID`: the project's Settings > General > Project ID (starts with `prj_`).
7. **Deploy:** push to `main`, or run the workflow from the Actions tab. The deploy job's summary
   shows the URL. If a secret is wrong, the workflow says which one and how to fix it.
8. **Start:** open the URL and create your account with the setup code. To bring your data along,
   use Settings > Export on your computer and Settings > Import online. Only you will see those
   projects. Then invite others under Settings > Who can sign in.

### Accounts and sharing

- **Inviting** someone gives you a link to send them. They choose their own password with it; it
  works once and for 7 days. If someone forgets their password, make them a new link the same way.
- **Forgot the password of the first account?** Nobody can send that one a link. Set a new
  `SETUP_CODE` in Vercel, deploy again, and choose "use a setup code" where you sign in.
- **Your own email and password** are under Settings > Your account. Changing either takes your
  current password, so nobody can lock you out from a browser you left open.
- **A new project is only yours.** To share it, edit it and tick who can see it, or choose
  "Everyone". Projects that others see have a small mark. The server enforces this, not just the
  screen. Someone who sees a project can change everything in it.
- **Everyone has their own Inbox** for quick tasks. New tasks go there unless you choose another
  project, and never to a shared one by themselves.
- **Updates** are for whoever sees the task, and go along when it moves to another project. You can
  edit your own; like anything in a project, everyone who sees one can delete it. `@name` only
  reaches people who see the project, and Daily says so while you write. The notification quotes
  the beginning of the update.
- **Personal** to each account: the time log and timer, routines, daily notes, the day's plan, what
  you kept in a review, starred projects, saved views and notifications. A review shows your own
  tasks and those of nobody.
- **Admins** can also invite and remove people, import data and restore backups. An import only
  adds: what is in the file becomes the admin's own, and nothing that is there changes. Restoring a
  backup is the only thing that replaces data: the projects that admin sees go back for everyone.
- **Working at the same time** is fine: two people can change different things about the same task.
  When both change the same field, the last one counts. What someone deleted stays deleted, and
  whoever was still editing it is told.

### Files on tasks

A task can have files of up to 25 MB each: drop them on it, or use **Add files**. PDFs, pictures and
text open in the browser; everything else is downloaded. Because files may hold personal data:

- **Who can open one** is checked each time: only people who are signed in and can see the task. No
  file has a link that works without that.
- **Each file is encrypted** with its own key before it is stored, under an id instead of its name.
  The keys are in the database. So the file storage by itself gives nothing away; whoever manages
  both the database and the storage could still read them.
- **Deleting** a file, its task or its project erases it for good after a day (the daily job does
  this). Until then it can be undone. Backups and exports contain neither files nor their names.
- **Before files reach more people**, because their task moves or their project is shared, Daily
  says who will be able to open them. Restoring a backup never opens up a project that is private.
- Daily doesn't scan files for viruses, and doesn't record who opened one.

Vercel's free plan includes 1 GB of files and, in a month, 2,000 uploads, 10,000 reads and 10 GB of
downloads (a file counts once for every 4 MB). When one of them is used up it locks the storage for
30 days, so Daily stops at 90% and says so. The limits are in `server/blobs.js`.

### What runs in the background

`vercel.json` calls the daily job at 12:00 UTC, which is early morning in the Americas; change
`schedule` there for another time. It reminds people of tasks that are due and runs date-based
automations. Without it, or when it is late, the app does the same when someone opens it. The job also
erases deleted files, which nothing else does.

Browser notifications carry no content: they only tell the browser to ask your server what is
new. On an iPhone or iPad they need Daily on the home screen first. Signing out ends them in that
browser.

Neon's free plan includes 5 GB of traffic a month. Daily asks for what changed since the last
time instead of loading everything, and only looks for news while someone is using the page.

## Automations

Open them with **Automate** on a board, or for all projects in Settings. A rule has three parts:

| Part        | You can choose                                                                             |
| ----------- | ------------------------------------------------------------------------------------------ |
| **When**    | the status, priority, owner or group changes; a task is created; a tag is added; all subtasks are done; a number of days before or after a due date; nothing happened for a while; every day, weekday, week or month |
| **Only if** | the status, priority, owner, group or tag is, or is not, something (optional)              |
| **Then**    | set the status, priority, owner or due date; move it to a group; add or remove a tag; add subtasks; notify someone; create a task |

One rule can set off another, each at most once per task and change, so they can't run in circles.
Rules about dates run once a day, look at the dates of tasks but not of subtasks, and catch up on
up to 14 missed days. They rest while a project is archived. Messages and names of new tasks can use
`{task}`, `{project}`, `{status}`, `{owner}`, `{due}` and `{date}`.

## Backups

Settings > Backups lists copies from the start of each day something changed (14 days), from
before you go back to one, and any you make yourself. Online, a backup holds what the person who
made it can see. Neither backups nor exports contain files on tasks.

Export saves everything you can see as a file, and Import adds such a file to what is there. Records
that are there already stay as they are, so adding a file twice does no harm, and one undo takes it
all back. Statuses, priorities and people go by name; missing ones are added to the lists that
everyone shares, which the question before the import mentions. Who wrote an update goes by name as
well; someone who has no account here is named in its text. Automations for every project are left
out when Daily has accounts, because they would work on other people's projects too. So are updates
on tasks that are here already and that other people see.

If you ever take the whole database back to an earlier moment in Neon, run this there afterwards, so
browsers load everything again instead of only what is new:

```sql
update daily_spaces set epoch = epoch + 1000 where space = 'team';
```

## How it is built

```
src/                React app (TypeScript)
  pages/            Home, Today, My work, Review, Projects, Board, Report, Settings, sign-in
  components/       Shared controls, task drawer, dialogs, automations, search, charts
  actions/          Every change. store.ts adds what follows from it, remembers undo, and saves
  lib/              Rules without a screen: automations, reports, filters, dates, data format
  sync/             Saving in the background, offline copy, other tabs and people, push
  styles/           One stylesheet per area; tokens.css has the colors
public/sw.js        Service worker: opens the app offline and shows notifications
server/             Express API, used both locally and on Vercel
  accounts.js       Sign-in, invites and account management
  files.js          Files on tasks: access, encryption, erasing; blobs.js is where they are kept
  morning.js        The daily job; it runs src/lib/morning.ts, bundled by "npm run build"
  storage/          One JSON file (your computer) or Postgres (online)
api/index.js        The Vercel serverless function
vercel.json         Vercel build settings, /api routing, the daily job and security headers
```

A change is shown at once, put in an outbox in the browser, and delivered in the background. The
server gives every change a version number, so a browser can ask for only what is newer than what
it has. A change to something that exists carries only the fields that differ.

| Command             | What it does                                                           |
| ------------------- | ---------------------------------------------------------------------- |
| `npm run dev`       | Development server with hot reload at http://localhost:4400            |
| `npm run demo`      | The same with made-up data, at http://localhost:4410                   |
| `npm run demo:team` | The same with three people who sign in, at http://localhost:4411       |
| `npm run build`     | Type-check, build the web app into `dist/` and the daily job's rules   |
| `npm start`         | Serve the built app (what `start.cmd` runs)                            |
| `npm test`          | All tests; the ones for Postgres run on PGlite, without a server       |
| `npm run typecheck` | TypeScript check                                                       |

| Variable         | Meaning                                                                    |
| ---------------- | -------------------------------------------------------------------------- |
| `DATABASE_URL`   | Postgres connection string (`POSTGRES_URL` also works). Turns on accounts; required on Vercel. Without it, `data/db.json` is used |
| `SETUP_CODE`     | Needed to create the first account on Vercel                               |
| `CRON_SECRET`    | Lets Vercel's daily job in                                                 |
| `PORT`           | Local port, 4400 by default                                                |
| `HOST`           | `127.0.0.1` by default (this computer only); `0.0.0.0` opens it to your network, which needs `DATABASE_URL` so that people sign in |
| `DAILY_DATA_DIR` | Where to keep `db.json` locally, `data/` by default                        |
