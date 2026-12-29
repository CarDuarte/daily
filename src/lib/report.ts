// A summary of a week or a month, to read here or paste into an email or a chat.

import type { Account, DB, Task, Update } from '../types';
import { addDays, formatDate, formatMinutes, fromKey, isoToKey, startOfWeek, toKey } from './dates';
import { monthOf } from './insights';
import { byOrder, isDone, kindOf, ownerOf, priorityRank } from './logic';
import { nameOf } from './people';
import { updatesOn } from './updates';

export type Period = 'week' | 'month';
export type ReportBy = 'project' | 'owner';

export interface Range {
  from: string;
  to: string;
  title: string;
}

/** `back` counts periods into the past: 0 is the current one. */
export function rangeOf(period: Period, back: number, today: string, weekStartsOn: number): Range {
  if (period === 'week') {
    const from = addDays(startOfWeek(today, weekStartsOn), -7 * back);
    const to = addDays(from, 6);
    return { from, to, title: `${formatDate(from)} – ${formatDate(to)}` };
  }
  const now = fromKey(today);
  const from = toKey(new Date(now.getFullYear(), now.getMonth() - back, 1));
  const to = toKey(new Date(now.getFullYear(), now.getMonth() - back + 1, 0));
  return { from, to, title: monthOf(from) };
}

export interface ReportItem {
  id: string;
  title: string;
  detail: string;
  /** What was written on the task in this period, in the order it happened. */
  updates?: { id: string; text: string; detail: string }[];
}

export interface ReportSection {
  key: 'done' | 'active' | 'updated' | 'next' | 'time' | 'notes';
  title: string;
  groups: { name: string; items: ReportItem[] }[];
  count: number;
}

export interface Report {
  title: string;
  sections: ReportSection[];
}

export interface ReportOptions {
  range: Range;
  by: ReportBy;
  today: string;
  /** Only this person's tasks. */
  ownerId?: string | null;
  projectId?: string | null;
  notes?: boolean;
  /** Names the people who wrote updates and aren't in the list of task owners. */
  accounts?: Pick<Account, 'id' | 'name'>[];
}

export function buildReport(db: DB, { range, by, today, ownerId = null, projectId = null, notes = false, accounts = [] }: ReportOptions): Report {
  const { settings } = db;
  const { from, to } = range;
  const projects = new Map(db.projects.map((p) => [p.id, p]));
  const all = db.tasks.filter((t) => (!ownerId || t.ownerId === ownerId) && (!projectId || t.projectId === projectId));
  // What was done stays part of its week when the project is archived later. What is open there isn't work any more.
  const tasks = all.filter((t) => projects.get(t.projectId)?.status !== 'archived');

  /** Sorts tasks under the project or person they belong to, in the order those have elsewhere. */
  const grouped = (list: Task[], detail: (t: Task) => string) => {
    const keys = by === 'project' ? [...db.projects].sort(byOrder).map((p) => [p.id, p.name]) : [...settings.people.map((p) => [p.id, p.name]), [null, 'No owner']];
    const keyOf = (t: Task) => (by === 'project' ? t.projectId : ownerOf(settings, t.ownerId)?.id ?? null);
    return keys
      .map(([key, name]) => ({
        name: name!,
        items: list
          .filter((t) => keyOf(t) === key)
          .map((t) => ({
            id: t.id,
            title: t.title,
            detail: [by === 'project' ? ownerOf(settings, t.ownerId)?.name : projects.get(t.projectId)?.name, detail(t)].filter(Boolean).join(', '),
          })),
      }))
      .filter((g) => g.items.length);
  };

  const done = all
    .filter((t) => t.completedAt && isDone(settings, t) && isoToKey(t.completedAt) >= from && isoToKey(t.completedAt) <= to)
    .sort((a, b) => a.completedAt!.localeCompare(b.completedAt!));
  const byPriority = (a: Task, b: Task) => priorityRank(settings, a.priorityId) - priorityRank(settings, b.priorityId) || byOrder(a, b);
  const active = tasks.filter((t) => kindOf(settings, t.statusId) === 'active').sort(byPriority);
  const horizon = addDays(to < today ? today : to, 7);
  const next = tasks.filter((t) => !isDone(settings, t) && t.dueDate && t.dueDate <= horizon).sort((a, b) => a.dueDate!.localeCompare(b.dueDate!));

  const current = to >= today;
  const sections: ReportSection[] = [
    { key: 'done', title: 'Done', groups: grouped(done, () => ''), count: done.length },
    // How things stand is only known for now, so a report on an earlier period leaves it out.
    ...(current
      ? ([
          { key: 'active', title: 'In progress', groups: grouped(active, (t) => settings.statuses.filter((s) => s.id === t.statusId && s.kind === 'active').map((s) => (t.progress ? `${s.name}, ${t.progress}%` : s.name)).join('')), count: active.length },
          { key: 'next', title: 'Due next', groups: grouped(next, (t) => (t.dueDate! < today ? `overdue since ${formatDate(t.dueDate!)}` : `due ${formatDate(t.dueDate!)}`)), count: next.length },
        ] as ReportSection[])
      : []),
  ];

  // Updates stand under their task where it is listed first. Tasks that aren't yet get a section of their own.
  const inPeriod = updatesOn(db.updates.filter((u) => isoToKey(u.createdAt) >= from && isoToKey(u.createdAt) <= to));
  const line = ({ id, by: writer, text, createdAt }: Update) => ({
    id, text, detail: [writer && nameOf(settings, accounts, writer), formatDate(isoToKey(createdAt))].filter(Boolean).join(', '),
  });
  const written = new Map(all.filter((t) => inPeriod(t).length).map((t) => [t.id, inPeriod(t).map(line).reverse()]));
  const listed = new Set(current ? [...done, ...active] : done);
  const updated = all.filter((t) => written.has(t.id) && !listed.has(t)).sort(byPriority);
  if (updated.length) sections.splice(current ? 2 : 1, 0, { key: 'updated', title: 'Also worked on', groups: grouped(updated, () => ''), count: updated.length });
  for (const item of sections.filter((s) => s.key !== 'next').flatMap((s) => s.groups.flatMap((g) => g.items))) item.updates = written.get(item.id);

  const minutes = new Map<string, number>();
  for (const a of db.activities) {
    if (a.date < from || a.date > to || (projectId && a.projectId !== projectId)) continue;
    const name = projects.get(a.projectId ?? '')?.name ?? 'No project';
    minutes.set(name, (minutes.get(name) ?? 0) + a.minutes);
  }
  if (minutes.size) {
    const items = [...minutes].sort((a, b) => b[1] - a[1]).map(([name, m]) => ({ id: name, title: name, detail: formatMinutes(m) }));
    const total = [...minutes.values()].reduce((sum, m) => sum + m, 0);
    sections.push({ key: 'time', title: `My time: ${formatMinutes(total)}`, groups: [{ name: '', items }], count: items.length });
  }
  if (notes) {
    const items = Object.entries(db.dayNotes)
      .filter(([date, text]) => date >= from && date <= to && text.trim())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, text]) => ({ id: date, title: text.trim(), detail: formatDate(date, true) }));
    if (items.length) sections.push({ key: 'notes', title: 'My notes', groups: [{ name: '', items }], count: items.length });
  }
  return { title: range.title, sections };
}

const heading = (s: ReportSection) => (s.key === 'time' || s.key === 'notes' ? s.title : `${s.title} (${s.count})`);

/** Escapes what Markdown would turn into formatting. */
const plainText = (text: string) => text.replace(/([\\`*_[\]])/g, '\\$1').replace(/\s*\n\s*/g, ' ');

export function toMarkdown({ title, sections }: Report): string {
  const lines = [`# ${title}`];
  for (const s of sections.filter((x) => x.count)) {
    lines.push('', `## ${heading(s)}`);
    for (const g of s.groups) {
      if (g.name) lines.push('', `**${plainText(g.name)}**`, '');
      else lines.push('');
      for (const i of g.items) {
        lines.push(`- ${plainText(i.title)}${i.detail ? ` (${plainText(i.detail)})` : ''}`);
        for (const u of i.updates ?? []) lines.push(`  - ${plainText(`${u.detail}: ${u.text}`)}`);
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** For pasting into Outlook, Word or Gmail with headings and lists. */
export function toHtml({ title, sections }: Report): string {
  const written = ({ updates }: ReportItem) => (updates ? `<ul>${updates.map((u) => `<li><span style="color:#666">${escapeHtml(u.detail)}:</span> ${escapeHtml(u.text).replaceAll('\n', '<br>')}</li>`).join('')}</ul>` : '');
  const items = (list: ReportItem[]) =>
    `<ul>${list.map((i) => `<li>${escapeHtml(i.title)}${i.detail ? ` <span style="color:#666">(${escapeHtml(i.detail)})</span>` : ''}${written(i)}</li>`).join('')}</ul>`;
  return `<h2>${escapeHtml(title)}</h2>${sections
    .filter((s) => s.count)
    .map((s) => `<h3>${escapeHtml(heading(s))}</h3>${s.groups.map((g) => (g.name ? `<p><b>${escapeHtml(g.name)}</b></p>` : '') + items(g.items)).join('')}`)
    .join('')}`;
}
