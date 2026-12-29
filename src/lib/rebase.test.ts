// Unsaved edits on the Settings page, while the settings change underneath.
import { describe, expect, it } from 'vitest';
import type { Label, Settings } from '../types';
import { buildSeed } from './logic';
import { rebase } from './rebase';

const person = (id: string, extra: Partial<Label> = {}): Label => ({ id, name: id.toUpperCase(), color: 'blue', ...extra });
const base: Settings = { ...buildSeed('2026-11-03').settings, people: [person('ana'), person('ben'), person('eva')] };
const people = (draft: Label[], current: Label[]) => rebase(base, { ...base, people: draft }, { ...base, people: current }).people;
const [ana, ben, eva] = base.people;
const dana = person('dana', { account: 'acc-dana' });

describe('edits of the settings that aren’t saved yet', () => {
  it('keep someone who was invited meanwhile', () => {
    const draft: Settings = { ...base, statuses: base.statuses.map((s, i) => (i ? s : { ...s, name: 'Renamed' })) };
    const next = rebase(base, draft, { ...base, people: [...base.people, dana] });
    expect(next.people).toEqual([...base.people, dana]);
    expect(next.statuses[0].name).toBe('Renamed');
    expect(people([ana, { ...ben, name: 'Benjamin' }, eva], [...base.people, dana])).toEqual([ana, { ...ben, name: 'Benjamin' }, eva, dana]);
  });

  it('change only the fields that were edited', () => {
    const linked = { ...ben, account: 'acc-ben', color: 'red' };
    expect(people([ana, { ...ben, name: 'Benjamin' }, eva], [ana, linked, eva])).toEqual([ana, { ...linked, name: 'Benjamin' }, eva]);
  });

  it('add and remove what was added and removed here, and leave removed what is gone by now', () => {
    const fay = person('fay');
    expect(people([ana, eva, fay], [...base.people, dana])).toEqual([ana, eva, fay, dana]);
    expect(people([ana, { ...ben, name: 'Benjamin' }, eva], [ana, eva])).toEqual([ana, eva]);
  });

  it('leave a new one where it was put', () => {
    const [fay, gus] = [person('fay'), person('gus')];
    expect(people([fay, ana, ben, gus, eva], base.people)).toEqual([fay, ana, ben, gus, eva]);
    expect(people([ana, ben, fay, gus, eva], [eva, ben, dana])).toEqual([eva, ben, fay, gus, dana]);
  });

  it('keep the order from here only when that was changed here', () => {
    expect(people([eva, ana, ben], [...base.people, dana])).toEqual([eva, ana, ben, dana]);
    expect(people([ana, { ...ben, name: 'Benjamin' }, eva], [eva, ben, ana]).map((p) => p.name)).toEqual(['EVA', 'Benjamin', 'ANA']);
  });

  it('never bring back saved views, starred projects or preferences from before', () => {
    const current: Settings = { ...base, views: [{ id: 'v', name: 'Mine', query: 'q=x' }], favorites: ['p'], weekStartsOn: base.weekStartsOn ? 0 : 1 };
    expect(rebase(base, { ...base, dailyGoalMinutes: 90 }, current)).toEqual({ ...current, dailyGoalMinutes: 90 });
    expect(rebase(base, base, current)).toEqual(current);
  });
});
