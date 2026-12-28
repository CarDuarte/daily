// Made-up data for "npm run demo": enough projects, tasks and history to try every page.
// The same day always gives the same data.
import fs from 'node:fs';
import { hashPassword } from './passwords.js';
import { createFileStorage } from './storage/file.js';
import { createPostgresStorage } from './storage/postgres.js';
import { emptyCollections, OWNER } from './storage/records.js';

const PEOPLE = [
  { id: 'alex', name: 'Alex', color: 'blue' },
  { id: 'priya', name: 'Priya', color: 'violet' },
  { id: 'sam', name: 'Sam', color: 'orange' },
];

const VERBS = ['Review', 'Document', 'Update', 'Test', 'Replace', 'Plan', 'Clean up', 'Automate'];

const PROJECTS = [
  { name: 'Office network upgrade', icon: '🖥️', groups: ['This month', 'Next', 'Later'], tags: ['network', 'hardware', 'vendor'], things: ['core switch', 'guest Wi-Fi', 'firewall rules', 'VPN access list', 'cabling map', 'access points', 'DNS records'] },
  { name: 'Backup and recovery', icon: '🛠️', groups: ['Urgent', 'Routine', 'Ideas'], tags: ['backup', 'security', 'storage'], things: ['restore drill', 'offsite copies', 'retention rules', 'backup alerts', 'tape archive', 'recovery runbook'] },
  { name: 'Website refresh', icon: '🚀', groups: ['Design', 'Content', 'Build', 'Launch'], tags: ['design', 'content', 'web'], things: ['home page', 'contact form', 'course catalog', 'photo library', 'accessibility report', 'search page', 'news archive'] },
  { name: 'Help desk', icon: '💼', groups: ['Open', 'Waiting', 'Improvements'], tags: ['support', 'printers', 'accounts'], things: ['ticket templates', 'printer queue', 'password reset guide', 'shared mailboxes', 'laptop inventory', 'onboarding checklist'] },
  { name: 'Data warehouse', icon: '📈', groups: ['Pipelines', 'Reports'], tags: ['data', 'reports', 'etl'], things: ['enrollment report', 'nightly import', 'finance export', 'data dictionary', 'dashboard filters'] },
  { name: 'Security review', icon: '🎯', groups: ['Findings', 'Policies'], tags: ['security', 'audit', 'accounts'], things: ['admin accounts', 'patch schedule', 'phishing training', 'audit log retention', 'certificate list'] },
  { name: 'Learning', icon: '📚', groups: ['Tasks'], tags: ['course', 'reading'], things: ['cloud certification notes', 'scripting course', 'reading list'], owner: 'alex' },
];

const NOTES = [
  'Agreed in the last meeting. The vendor sends the quote first, then we pick a date that does not clash with the busy week at the start of term.',
  'Background: this was set up years ago and nobody wrote down why. Check with the people who use it before changing anything, take a copy of the current settings, and write the result here so the next person does not have to start over. If it turns out to be unused, close this and remove it from the inventory as well.',
  'See https://example.com/docs/setup for the current steps. They are out of date from step 4 on.',
  '',
  'Waiting on access. Asked twice so far.',
];

const STEPS = [
  ['Ask who uses it', 'Take a copy', 'Make the change', 'Tell everyone'],
  ['Get a quote', 'Agree on a date', 'Order the parts', 'Install and test'],
  ['Write a first draft', 'Ask for comments', 'Publish it'],
  ['List what is there', 'Remove what nobody needs', 'Go through it with the team'],
];

const DEMO_PASSWORD = 'just trying daily';

/** One person's data in a folder, started over each time. */
export async function createDemoStorage(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  const storage = createFileStorage(dir);
  await storage.open().apply(everythingIn(demoCollections()));
  return storage;
}

/** Three people who share the projects, in a database that only exists in memory. */
export async function createTeamDemoStorage() {
  const { createInProcessPostgres } = await import('./in-process-postgres.js');
  const storage = createPostgresStorage(await createInProcessPostgres().empty());
  const password = await hashPassword(DEMO_PASSWORD);
  const account = (id, name, role) => ({ id, name, role, password, login: `${name.toLowerCase()}@example.com` });
  await storage.accounts.addOwner(account(OWNER, 'Alex', 'admin'));
  await storage.accounts.add(account('priya', 'Priya', 'member'));
  await storage.accounts.add(account('sam', 'Sam', 'member'));

  const collections = demoCollections();
  const settings = collections.meta.find((m) => m.id === 'settings');
  settings.people = settings.people.map((person) => ({ ...person, account: person.id === 'alex' ? OWNER : person.id }));
  for (const p of collections.projects) if (p.name === 'Learning' || p.name === 'Inbox') p.members = [OWNER];
  collections.meta.find((m) => m.id === 'prefs').inboxProject = 'seed-inbox';
  await storage.open(OWNER).apply(everythingIn(collections));
  return { ...storage, demoPassword: DEMO_PASSWORD, demoLogins: ['alex@example.com', 'priya@example.com', 'sam@example.com'] };
}

const everythingIn = (collections) => ({ put: Object.entries(collections).flatMap(([c, records]) => records.map((d) => ({ c, d }))), del: [] });

const pad = (n) => String(n).padStart(2, '0');
const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function demoCollections(now = new Date()) {
  const random = generator(20);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const chance = (p) => random() < p;
  const day = (offset) => keyOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset));
  const at = (offset, hour = 10) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, hour, Math.floor(random() * 60)).toISOString();

  const cols = emptyCollections();
  cols.meta.push(
    {
      id: 'settings',
      statuses: [
        { id: 'todo', name: 'Not started', color: 'gray', kind: 'todo' },
        { id: 'working', name: 'Working on it', color: 'warning', kind: 'active' },
        { id: 'stuck', name: 'Stuck', color: 'critical', kind: 'active' },
        { id: 'done', name: 'Done', color: 'good', kind: 'done' },
      ],
      priorities: [
        { id: 'critical', name: 'Critical', color: 'p4' },
        { id: 'high', name: 'High', color: 'p3' },
        { id: 'medium', name: 'Medium', color: 'p2' },
        { id: 'low', name: 'Low', color: 'p1' },
      ],
      people: PEOPLE,
    },
    { id: 'prefs', weekStartsOn: 1, dailyGoalMinutes: 360, views: [], favorites: ['demo-p0'], collapsed: [] },
    { id: 'timer', timer: null },
  );

  const colors = ['blue', 'orange', 'aqua', 'yellow', 'magenta', 'green', 'violet', 'red'];
  const stamps = (created, updated = created) => ({ createdAt: created, updatedAt: updated });

  cols.projects.push({
    ...stamps(at(-90)), id: 'seed-inbox', name: 'Inbox', icon: '📥', color: 'gray', status: 'active', order: 0,
    description: 'Quick tasks that don’t belong to a project yet.', startDate: null, dueDate: null, progressMode: 'auto', manualProgress: 0,
  });
  cols.groups.push({ ...stamps(at(-90)), id: 'seed-inbox-tasks', projectId: 'seed-inbox', name: 'Tasks', color: 'gray', order: 0 });

  PROJECTS.forEach((p, pi) => {
    const projectId = `demo-p${pi}`;
    cols.projects.push({
      ...stamps(at(-90)), id: projectId, name: p.name, icon: p.icon, color: colors[pi % colors.length], order: pi + 1,
      status: pi === 4 ? 'on_hold' : 'active', description: `A made-up project about the ${p.things[0]} and more.`,
      startDate: day(-80), dueDate: pi % 2 ? null : day(20 + pi * 9), progressMode: 'auto', manualProgress: 0,
    });
    p.groups.forEach((name, gi) => {
      cols.groups.push({ ...stamps(at(-90)), id: `${projectId}-g${gi}`, projectId, name, color: colors[(pi + gi) % colors.length], order: gi });
    });
    p.things.flatMap((thing) => VERBS.map((verb) => `${verb} the ${thing}`)).forEach((title, ti) => {
      if (chance(0.35)) return;
      const created = -5 - Math.floor(random() * 80);
      const roll = random();
      const statusId = roll < 0.52 ? 'done' : roll < 0.64 ? 'working' : roll < 0.7 ? 'stuck' : 'todo';
      const finished = statusId === 'done' ? Math.min(0, created + 2 + Math.floor(random() * 50)) : null;
      const touched = finished ?? Math.min(-1, created + Math.floor(random() * 30));
      cols.tasks.push({
        ...stamps(at(created), at(touched)),
        id: `demo-t${pi}-${ti}`,
        projectId,
        groupId: `${projectId}-g${ti % p.groups.length}`,
        title,
        statusId,
        priorityId: chance(0.4) ? pick(['critical', 'high', 'high', 'medium', 'medium', 'low']) : null,
        ownerId: p.owner ?? (chance(0.45) ? pick(PEOPLE).id : null),
        progress: statusId === 'done' ? 100 : statusId === 'todo' ? 0 : 10 + 5 * Math.floor(random() * 14),
        startDate: chance(0.3) ? day(created) : null,
        dueDate: statusId !== 'done' && chance(0.25) ? day(-4 + Math.floor(random() * 26)) : null,
        estimateHours: chance(0.2) ? pick([0.5, 1, 2, 3, 5]) : null,
        tags: [...new Set([pick(p.tags), ...(chance(0.4) ? [pick(p.tags)] : []), ...(chance(0.08) ? ['quick win'] : [])])],
        notes: pick(NOTES),
        subtasks: chance(0.2)
          ? STEPS[ti % STEPS.length].map((step, i) => {
              const done = statusId === 'done' || i < 1;
              const started = i === 1 && statusId !== 'todo';
              const dated = statusId !== 'done' && ti % 3 > 0 && i < 3;
              return { id: `s${i}`, title: step, done, statusId: done ? 'done' : started ? statusId : null, dueDate: dated ? day(((ti * 7 + pi * 3) % 13) - 5 + i * 3) : null };
            })
          : [],
        order: ti,
        completedAt: finished === null ? null : at(finished, 15),
      });
    });
  });

  // Something for the Today page: two tasks for today, two left over from earlier days.
  const open = cols.tasks.filter((t) => t.statusId !== 'done' && t.projectId !== 'demo-p4');
  [0, 0, -1, -3].forEach((offset, i) => {
    if (open[i * 7]) cols.plans.push({ id: open[i * 7].id, date: day(offset) });
  });

  const WORK = ['Answered tickets', 'Checked the overnight jobs', 'Planning call', 'Wrote up notes', 'Fixed a printer', 'Reviewed changes'];
  for (let offset = -34; offset <= 0; offset++) {
    const weekday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset).getDay();
    if (weekday === 0 || weekday === 6) continue;
    const entries = offset === 0 ? 2 : 2 + Math.floor(random() * 3);
    for (let i = 0; i < entries; i++) {
      const task = chance(0.5) ? pick(cols.tasks) : null;
      cols.activities.push({
        ...stamps(at(offset)), id: `demo-a${-offset}-${i}`, date: day(offset), startTime: `${pad(9 + i * 2)}:${pick(['00', '15', '30'])}`,
        minutes: 15 * (2 + Math.floor(random() * 7)), title: task?.title ?? pick(WORK), notes: '',
        projectId: task?.projectId ?? (chance(0.6) ? `demo-p${Math.floor(random() * 6)}` : null), taskId: task?.id ?? null,
      });
    }
    const checks = ['demo-r0', 'demo-r1'].filter(() => chance(0.8));
    if (offset < 0 && checks.length) cols.routineChecks.push({ id: day(offset), routineIds: checks });
  }

  cols.routines.push(
    { ...stamps(at(-60)), id: 'demo-r0', name: 'Check the backups', days: [1, 2, 3, 4, 5], color: 'blue', order: 0, archived: false },
    { ...stamps(at(-60)), id: 'demo-r1', name: 'Clear the inbox', days: [1, 2, 3, 4, 5], color: 'aqua', order: 1, archived: false },
  );
  cols.dayNotes.push(
    { id: day(-1), text: 'The restore drill took half the time it did last month.' },
    { id: day(-2), text: 'Vendor call moved to next week. Ask about the spare switch.' },
  );
  return cols;
}

/** Small seeded random numbers (mulberry32), so the demo looks the same on every start. */
function generator(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
