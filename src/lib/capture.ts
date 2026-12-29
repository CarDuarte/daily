// Understands tasks typed in one line: "Renew certificate fri !high #security @ana ~2h /website".
// What it recognizes is shown as you type, and each part can be turned back into plain text.

import type { DB, Repeat } from '../types';
import { addDays, formatRelative, fromKey, parseDuration, toKey, WEEKDAY_NAMES, weekday } from './dates';
import { plain } from './filter';
import { byOrder } from './logic';
import { describeRepeat } from './repeat';

export type TokenKind = 'due' | 'repeat' | 'priority' | 'owner' | 'project' | 'tag' | 'estimate';

export interface Token {
  kind: TokenKind;
  /** As typed. */
  text: string;
  /** What it was understood as. */
  label: string;
}

export interface Captured {
  title: string;
  tokens: Token[];
  dueDate: string | null;
  repeat: Repeat | null;
  priorityId: string | null;
  ownerId: string | null;
  projectId: string | null;
  tags: string[];
  estimateHours: number | null;
}

const DAYS = 'sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?';
const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const MONTH_KEYS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const dayIndex = (name: string) => WEEKDAY_NAMES.findIndex((d) => d.toLowerCase().startsWith(name.toLowerCase().slice(0, 3)));

/** Whether this computer writes 12/24 (month first) or 24/12. */
function monthFirst(): boolean {
  const parts = new Intl.DateTimeFormat(undefined).formatToParts(new Date(2026, 11, 24)).map((p) => p.type);
  return parts.indexOf('month') < parts.indexOf('day');
}

/** The next time a day of the month comes round, this year or next; null for dates like Feb 30. */
function dateOf(today: string, month: number, day: number, year?: number): string | null {
  const build = (y: number) => {
    const date = new Date(y, month, day);
    return date.getMonth() === month && date.getDate() === day ? toKey(date) : null;
  };
  if (year !== undefined) return build(year < 100 ? 2000 + year : year);
  const thisYear = fromKey(today).getFullYear();
  const soon = build(thisYear);
  return soon && soon >= today ? soon : build(thisYear + 1) ?? soon;
}

/** The first such weekday after today. */
const nextWeekday = (today: string, day: number) => addDays(today, (day - weekday(today) + 6) % 7 + 1);

type DateRule = [RegExp, (m: RegExpExecArray, today: string) => string | null];

const DATE_RULES: DateRule[] = [
  [/(\d{4})-(\d{2})-(\d{2})/, (m, today) => dateOf(today, Number(m[2]) - 1, Number(m[3]), Number(m[1]))],
  [/today|tod/, (_, today) => today],
  [/tomorrow|tmrw?|tmr/, (_, today) => addDays(today, 1)],
  [/in (\d{1,3}) (day|week|month)s?/, (m, today) => {
    const n = Number(m[1]);
    if (m[2] !== 'month') return addDays(today, n * (m[2] === 'week' ? 7 : 1));
    const from = fromKey(today);
    return toKey(new Date(from.getFullYear(), from.getMonth() + n, from.getDate()));
  }],
  [/next week/, (_, today) => nextWeekday(today, 1)],
  [new RegExp(`next (${DAYS})`), (m, today) => {
    // "Next Friday" said on a Tuesday means the one in the following week.
    const first = nextWeekday(today, dayIndex(m[1]));
    return first < nextWeekday(today, 1) ? addDays(first, 7) : first;
  }],
  [new RegExp(`(${MONTHS})\\.? (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?`), (m, today) =>
    dateOf(today, MONTH_KEYS.indexOf(m[1].slice(0, 3)), Number(m[2]), m[3] ? Number(m[3]) : undefined)],
  [new RegExp(`(\\d{1,2})(?:st|nd|rd|th)? (?:of )?(${MONTHS})\\.?(?: (\\d{4}))?`), (m, today) =>
    dateOf(today, MONTH_KEYS.indexOf(m[2].slice(0, 3)), Number(m[1]), m[3] ? Number(m[3]) : undefined)],
  [/(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?/, (m, today) => {
    const [a, b] = [Number(m[1]), Number(m[2])];
    const [month, day] = monthFirst() ? [a, b] : [b, a];
    return month >= 1 && month <= 12 ? dateOf(today, month - 1, day, m[3] ? Number(m[3]) : undefined) : null;
  }],
  [new RegExp(`(${DAYS})`), (m, today) => nextWeekday(today, dayIndex(m[1]))],
];

/** `keep` lists recognized parts (as typed) to leave in the title as plain text. */
export function capture(input: string, db: Pick<DB, 'settings' | 'projects' | 'tasks'>, today: string, keep: string[] = []): Captured {
  const { settings } = db;
  const kept = new Set(keep.map((k) => k.toLowerCase()));
  const result: Captured = {
    title: '', tokens: [], dueDate: null, repeat: null, priorityId: null, ownerId: null, projectId: null, tags: [], estimateHours: null,
  };
  const found: { start: number; end: number; token: Token }[] = [];
  let rest = input;

  /**
   * Looks for a pattern standing on its own; `accept` returns its meaning in words, or null for "just text".
   * Punctuation may follow, as in "@ana, today": a pattern that ends in "+?" leaves it out.
   */
  const take = (kind: TokenKind, pattern: string, accept: (m: RegExpExecArray) => string | null, all = false) => {
    const re = new RegExp(`(?<=^|\\s)(?:${pattern})(?=[,.;!?]*(?:\\s|$))`, 'gi');
    for (let m = re.exec(rest); m; m = re.exec(rest)) {
      const text = m[0];
      const label = kept.has(text.toLowerCase()) ? null : accept(m);
      if (label === null) continue;
      found.push({ start: m.index, end: m.index + text.length, token: { kind, text, label } });
      // Blank it out, so the positions of the others stay right.
      rest = rest.slice(0, m.index) + '\u0000'.repeat(text.length) + rest.slice(m.index + text.length);
      if (!all) return;
    }
  };
  const lower = (m: RegExpExecArray) => m.map((g) => g?.toLowerCase()) as unknown as RegExpExecArray;

  take('repeat', `every (?:(\\d{1,2}) )?(days?|weeks?|months?|years?|${DAYS})`, (match) => {
    const m = lower(match);
    const every = Math.max(1, Number(m[1] ?? 1));
    const unit = /^(day|week|month|year)s?$/.exec(m[2])?.[1] as Repeat['unit'] | undefined;
    if (unit) result.repeat = { every, unit };
    else {
      result.repeat = { every, unit: 'week' };
      result.dueDate = nextWeekday(today, dayIndex(m[2]));
    }
    return unit ? describeRepeat(result.repeat) : `Every ${every > 1 ? `${every} weeks on ` : ''}${WEEKDAY_NAMES[dayIndex(m[2])]}`;
  });

  for (const [rule, read] of DATE_RULES) {
    if (result.dueDate) break;
    take('due', `(?:(?:due|by|on|before) )?(?:${rule.source})`, (m) => {
      const date = read(lower(m), today);
      if (!date) return null;
      result.dueDate = date;
      return `Due ${formatRelative(date, today)}`;
    });
  }

  take('estimate', '~(\\S+?)', (m) => {
    const minutes = /^\d+([.,]\d+)?$/.test(m[1]) ? Number(m[1].replace(',', '.')) * 60 : parseDuration(m[1]);
    if (!minutes) return null;
    result.estimateHours = Math.round((minutes / 60) * 100) / 100;
    return `${result.estimateHours} h`;
  });

  take('priority', '!(\\S+?)', (m) => {
    const wanted = plain(m[1]);
    const priority = settings.priorities.find((p) => plain(p.name).startsWith(wanted)) ?? settings.priorities[Number(wanted) - 1];
    if (!priority) return null;
    result.priorityId = priority.id;
    return priority.name;
  });

  const startsWithWord = (name: string, wanted: string) => plain(name).split(/\s+/).some((word) => word.startsWith(wanted));

  take('owner', '@(\\S+?)', (m) => {
    const wanted = plain(m[1]);
    const person = settings.people.find((p) => plain(p.name) === wanted) ?? settings.people.find((p) => startsWithWord(p.name, wanted));
    if (!person) return null;
    result.ownerId = person.id;
    return person.name;
  });

  take('project', '/(\\S+?)', (m) => {
    const wanted = plain(m[1]);
    const open = db.projects.filter((p) => p.status === 'active' || p.status === 'on_hold').sort(byOrder);
    const project = open.find((p) => plain(p.name).startsWith(wanted)) ?? open.find((p) => startsWithWord(p.name, wanted));
    if (!project) return null;
    result.projectId = project.id;
    return project.name;
  });

  take('tag', '#([^\\s#,]*?\\p{L}[^\\s#,]*?)'.replace('\\p{L}', '[a-zA-Z\\u00C0-\\u024F]'), (m) => {
    // Use the spelling that is already there, so "#VPN" and "#vpn" don't become two tags.
    const known = db.tasks.flatMap((t) => t.tags).find((t) => plain(t) === plain(m[1]));
    const tag = known ?? m[1];
    if (!result.tags.includes(tag)) result.tags.push(tag);
    return `#${tag}`;
  }, true);

  result.tokens = found.sort((a, b) => a.start - b.start).map((f) => f.token);
  result.title = rest
    .replace(/([,;])\s*\u0000+\s*[,;]/g, '$1')
    .replace(/[,;]\s*\u0000+(?=[.!?])/g, '')
    .replace(/\s*\u0000+(?=[,.;!?])/g, '')
    .replace(/[\u0000\s]+/g, ' ')
    .replace(/^[\s,;]+|[\s,;]+$/g, '');
  // A task needs a name: when everything was understood as something else, it was the name.
  if (/^[\s.,;!?]*$/.test(result.title) && input.trim()) return { ...capture('', db, today), title: input.trim() };
  return result;
}
