import { describe, expect, it } from 'vitest';
import type { DB, Label, Task } from '../types';
import { buildSeed } from './logic';
import { mentionsIn, piecesOf, whoHears } from './mentions';

const person = (id: string, name: string, account: string | null = id): Label => ({ id, name, color: 'blue', account });
const people = [person('ana', 'Ana López'), person('ana2', 'Ana Ruiz'), person('ben', 'Ben'), person('bo', 'Ben Oduya'), person('mj', 'María-José O’Brien'), person('luis', 'Luis', null)];

describe('mentions', () => {
  const found = (text: string) => mentionsIn(text, people).map((m) => [text.slice(m.start, m.end), ...m.people.map((p) => p.id)]);

  it.each([
    ['@Ana López can you look?', [['@Ana López', 'ana']]],
    ['Ask @ana lopez, please', [['@ana lopez', 'ana']]],
    ['(@Lopez)', [['@Lopez', 'ana']]],
    ['@ben: done. @Ben Oduya: not yet', [['@ben', 'ben'], ['@Ben Oduya', 'bo']]],
    ['Thanks @oduya’s team', [['@oduya', 'bo']]],
    ['@maria-jose o’brien and @brien', [['@maria-jose o’brien', 'mj'], ['@brien', 'mj']]],
    ['@ana.Then we go', [['@ana', 'ana', 'ana2']]],
    ['First line\n@Luis', [['@Luis', 'luis']]],
  ])('are found in "%s"', (text, expected) => {
    expect(found(text)).toEqual(expected);
  });

  it.each(['info@ana.example', 'a+b@ben', '@nobody', '@', '@ ben', '@benjamin', '@an', '@o', 'ana, ben and luis', '@2nd floor'])('aren’t seen in "%s"', (text) => {
    expect(found(text)).toEqual([]);
  });

  it('are marked in the text, and so are links, but not what is in a link', () => {
    const text = 'See https://example.com/@ben?x=1, @ben.\nhttp://b.example!';
    const pieces = piecesOf(text, people);
    expect(pieces.map((p) => p.text).join('')).toBe(text);
    expect(pieces.filter((p) => p.as)).toEqual([{ text: 'https://example.com/@ben?x=1', as: 'link' }, { text: '@ben', as: 'mention' }, { text: 'http://b.example', as: 'link' }]);
    expect(piecesOf('javascript:alert(1) https://', people)).toEqual([{ text: 'javascript:alert(1) https://' }]);
    expect(piecesOf('', people)).toEqual([]);
  });
});

describe('who hears about an update', () => {
  const seed = buildSeed('2026-11-03');
  const db = (members: string[] | null): DB => ({ ...seed, settings: { ...seed.settings, people }, projects: seed.projects.map((p) => ({ ...p, members })) });
  const task = (ownerId: string | null): Task => ({ ...seed.tasks[0], ownerId });
  const hears = (ownerId: string | null, text: string, members: string[] | null = null, before?: string) => {
    const { told, cannot } = whoHears(db(members), task(ownerId), text, 'me', before);
    return { told: told.map((r) => `${r.to}${r.mentioned ? ' mentioned' : ''}`), cannot: cannot.map((p) => p.id) };
  };

  it('is the owner, and whoever is mentioned', () => {
    expect(hears('ben', 'Done')).toEqual({ told: ['ben'], cannot: [] });
    expect(hears('ben', '@Ben Oduya, @oduya: done')).toEqual({ told: ['bo mentioned', 'ben'], cannot: [] });
    expect(hears('ben', '@ben @ben')).toEqual({ told: ['ben mentioned'], cannot: [] });
    expect(hears(null, 'Done')).toEqual({ told: [], cannot: [] });
  });

  it('isn’t you, someone without an account, or someone who can’t see the project', () => {
    expect(whoHears(db(null), task('ben'), '@ben note to self', 'ben')).toEqual({ told: [], cannot: [] });
    expect(hears('luis', '@luis')).toEqual({ told: [], cannot: ['luis'] });
    expect(hears('ben', '@Ana López and @ben', ['ana', 'me'])).toEqual({ told: ['ana mentioned'], cannot: ['ben'] });
  });

  it('is only someone new after an edit', () => {
    expect(hears('ben', 'Done, @luis @Ana López @oduya', null, 'Done @luis, @oduya')).toEqual({ told: ['ana mentioned'], cannot: [] });
    expect(hears('ben', 'Fixed a typo', null, 'Fixd a typo')).toEqual({ told: [], cannot: [] });
  });
});
