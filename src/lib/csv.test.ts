import { expect, it, vi } from 'vitest';
import { taskRows } from './csv';
import { buildSeed } from './logic';

it('lists tasks with the day they were finished here, also when it was tomorrow in London', () => {
  vi.stubEnv('TZ', 'America/Mexico_City');
  try {
    const seed = buildSeed('2026-11-03');
    const [task] = seed.tasks;
    const rows = taskRows({ ...seed, tasks: [{ ...task, completedAt: '2026-12-29T01:30:00.000Z' }, { ...task, completedAt: null }] });
    const column = rows[0].indexOf('Completed');
    expect(rows.slice(1).map((row) => row[column])).toEqual(['2026-12-28', null]);
  } finally {
    vi.unstubAllEnvs();
  }
});
