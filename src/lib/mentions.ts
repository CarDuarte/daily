// "@name" in an update: whom it means, and who hears about the update.

import type { DB, Label, Task } from '../types';
import { plain } from './filter';
import { canSee } from './people';

export interface Mention {
  /** Where it is in the text, "@" included. */
  start: number;
  end: number;
  /** Usually one person. Several when only a first name was written that they share. */
  people: Label[];
}

/** An "@" that begins a word, and isn't in the middle of an address. */
const AT = /(?<![\p{L}\p{N}._%+-])@(?=[\p{L}\p{N}])/gu;
const WORD = '[\\p{L}\\p{M}\\p{N}]+';

const wordsOf = (name: string) => (name.match(new RegExp(WORD, 'gu')) ?? []).map(plain);

/** The words from a place in the text on, as long as nothing but a space or a hyphen is between them. */
function wordsFrom(text: string, start: number, max: number): { word: string; end: number }[] {
  const next = new RegExp(`[ \\u00a0'’._-]{0,2}(${WORD})`, 'uy');
  next.lastIndex = start;
  const words: { word: string; end: number }[] = [];
  for (let m = next.exec(text); m && words.length < max; m = next.exec(text)) words.push({ word: plain(m[1]), end: next.lastIndex });
  return words;
}

/**
 * Finds the people a text mentions: "@Ana López" or, where that is enough, "@ana" or "@lopez".
 * Capitals and accents don't matter. An "@" with another word behind it is just text.
 */
export function mentionsIn(text: string, people: Label[]): Mention[] {
  const names = people.map((person) => ({ person, words: wordsOf(person.name) })).filter((n) => n.words.length);
  const longest = Math.max(0, ...names.map((n) => n.words.length));
  return [...text.matchAll(AT)].flatMap(({ index: start }) => {
    const written = wordsFrom(text, start + 1, longest);
    if (!written.length) return [];
    const whole = names.filter((n) => n.words.every((word, i) => written[i]?.word === word));
    const length = Math.max(1, ...whole.map((n) => n.words.length));
    const found = whole.length ? whole.filter((n) => n.words.length === length) : names.filter((n) => written[0].word.length > 1 && n.words.includes(written[0].word));
    return found.length ? [{ start, end: written[length - 1].end, people: found.map((n) => n.person) }] : [];
  });
}

export interface Recipient {
  /** The account. */
  to: string;
  person: Label;
  mentioned: boolean;
}

/**
 * Who hears about what `me` writes on a task: its owner, and the people it mentions, if they can see
 * the project. `cannot` are those it mentions who can't. After an edit, `before` is the earlier
 * text: then only someone who wasn't mentioned in it hears of it.
 */
export function whoHears(db: DB, task: Task, text: string, me: string, before: string | null = null): { told: Recipient[]; cannot: Label[] } {
  const { people } = db.settings;
  const mentionedIn = (words: string) => new Set(mentionsIn(words, people).flatMap((m) => m.people));
  const already = mentionedIn(before ?? '');
  const mentioned = [...mentionedIn(text)].filter((p) => !already.has(p) && p.account !== me);
  const owner = before === null ? people.find((p) => p.id === task.ownerId && p.account !== me) : undefined;
  const sees = (p: Label) => Boolean(p.account) && canSee(db, task.projectId, p.account!);
  return {
    told: [...new Set([...mentioned, ...(owner ? [owner] : [])])].filter(sees).map((person) => ({ to: person.account!, person, mentioned: mentioned.includes(person) })),
    cannot: mentioned.filter((p) => !sees(p)),
  };
}

const LINK = /https?:\/\/[^\s<>"')\]]*[^\s<>"')\].,;:!?]/g;

export interface Piece {
  text: string;
  /** What it is, when it isn't plain text. */
  as?: 'link' | 'mention';
}

/** An update cut into plain text, links and mentions, for showing it. */
export function piecesOf(text: string, people: Label[]): Piece[] {
  const links = [...text.matchAll(LINK)].filter((m) => URL.canParse(m[0])).map((m) => ({ start: m.index, end: m.index + m[0].length, as: 'link' as const }));
  const mentions = mentionsIn(text, people)
    .filter((m) => !links.some((l) => m.start < l.end && m.end > l.start))
    .map(({ start, end }) => ({ start, end, as: 'mention' as const }));
  const pieces: Piece[] = [];
  let at = 0;
  for (const { start, end, as } of [...links, ...mentions].sort((a, b) => a.start - b.start)) {
    if (start > at) pieces.push({ text: text.slice(at, start) });
    pieces.push({ text: text.slice(start, end), as });
    at = end;
  }
  if (at < text.length) pieces.push({ text: text.slice(at) });
  return pieces;
}
