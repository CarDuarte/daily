import { describe, expect, it } from 'vitest';
import type { Task } from '../types';
import { addDays, parseDuration, startOfWeek } from './dates';
import {
  applyTaskRules,
  buildSeed,
  defaultSettings,
  effectiveProgress,
  ownerOf,
  projectProgress,
  routineStreak,
  taskDefaults,
} from './logic';

const settings = defaultSettings();
const seed = buildSeed('2026-11-03');
const now = new Date('2026-11-03T10:00:00.000Z');
const task = (patch: Partial<Task> = {}): Task => ({ ...seed.tasks[0], statusId: 'todo', progress: 0, completedAt: null, ...patch });

describe('task rules', () => {
  it('marks a task done when it reaches 100%', () => {
    expect(applyTaskRules(task({ statusId: 'working', progress: 60 }), { progress: 100 }, settings, now)).toEqual({
      progress: 100,
      statusId: 'done',
      completedAt: now.toISOString(),
    });
  });

  it('sets 100% when the status becomes done', () => {
    expect(applyTaskRules(task({ statusId: 'working', progress: 40 }), { statusId: 'done' }, settings, now)).toEqual({
      statusId: 'done',
      progress: 100,
      completedAt: now.toISOString(),
    });
  });

  it('reopens a done task when its progress drops', () => {
    const done = task({ statusId: 'done', progress: 100, completedAt: now.toISOString() });
    expect(applyTaskRules(done, { progress: 80 }, settings, now)).toEqual({ progress: 80, statusId: 'working', completedAt: null });
  });

  it('starts a not-started task when its progress moves off 0%', () => {
    expect(applyTaskRules(task(), { progress: 25 }, settings, now)).toEqual({ progress: 25, statusId: 'working' });
  });

  it('leaves other in-progress statuses alone', () => {
    expect(applyTaskRules(task({ statusId: 'stuck', progress: 20 }), { progress: 30 }, settings, now)).toEqual({ progress: 30 });
  });

  it('resets progress when a done task goes back to not started', () => {
    const done = task({ statusId: 'done', progress: 100, completedAt: now.toISOString() });
    expect(applyTaskRules(done, { statusId: 'todo' }, settings, now)).toEqual({ statusId: 'todo', completedAt: null, progress: 0 });
  });

  it('keeps progress between 0 and 100', () => {
    expect(applyTaskRules(task({ statusId: 'working', progress: 50 }), { progress: 140 }, settings, now)).toMatchObject({
      progress: 100,
      statusId: 'done',
    });
    expect(applyTaskRules(task({ statusId: 'working', progress: 50 }), { progress: -5 }, settings, now)).toEqual({ progress: 0 });
  });
});

describe('progress', () => {
  it('averages a project’s tasks, counting done tasks as 100%', () => {
    const project = seed.projects[1];
    const tasks = [
      task({ id: 'a', projectId: project.id, statusId: 'working', progress: 50 }),
      task({ id: 'b', projectId: project.id, statusId: 'done', progress: 20 }),
      task({ id: 'c', projectId: 'another-project', statusId: 'todo', progress: 0 }),
    ];
    expect(effectiveProgress(settings, tasks[1])).toBe(100);
    expect(projectProgress(project, tasks, settings)).toBe(75);
    expect(projectProgress({ ...project, progressMode: 'manual', manualProgress: 30 }, tasks, settings)).toBe(30);
    expect(projectProgress({ ...project, id: 'empty' }, tasks, settings)).toBe(0);
  });
});

describe('routine streaks', () => {
  // 2026-11-03 is a Tuesday; the routine runs on weekdays.
  const routine = { ...seed.routines[0], days: [1, 2, 3, 4, 5] };
  const on = (...dates: string[]) => Object.fromEntries(dates.map((d) => [d, [routine.id]]));

  it('counts scheduled days in a row, skipping the weekend', () => {
    expect(routineStreak(routine, on('2026-10-30', '2026-11-02', '2026-11-03'), '2026-11-03')).toBe(3);
  });

  it('does not break the streak for a day not checked yet', () => {
    expect(routineStreak(routine, on('2026-11-02'), '2026-11-03')).toBe(1);
  });

  it('breaks on a missed scheduled day', () => {
    expect(routineStreak(routine, on('2026-10-29', '2026-11-03'), '2026-11-03')).toBe(1);
  });
});

describe('dates', () => {
  it('parses durations the way people type them', () => {
    expect(parseDuration('45')).toBe(45);
    expect(parseDuration('45m')).toBe(45);
    expect(parseDuration('1h')).toBe(60);
    expect(parseDuration('1.5h')).toBe(90);
    expect(parseDuration('1,5h')).toBe(90);
    expect(parseDuration('1h30')).toBe(90);
    expect(parseDuration('1h 30m')).toBe(90);
    expect(parseDuration('1:15')).toBe(75);
    expect(parseDuration('')).toBeNull();
    expect(parseDuration('soon')).toBeNull();
  });

  it('finds the start of the week and crosses month ends', () => {
    expect(startOfWeek('2026-11-03', 1)).toBe('2026-11-02');
    expect(startOfWeek('2026-11-03', 0)).toBe('2026-11-01');
    expect(addDays('2026-10-31', 1)).toBe('2026-11-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('owners', () => {
  const settings = { ...defaultSettings(), people: [{ id: 'carlos', name: 'Carlos', color: 'blue' }] };

  it('starts with no people and new tasks without an owner', () => {
    expect(defaultSettings().people).toEqual([]);
    expect(taskDefaults(defaultSettings()).ownerId).toBeNull();
  });

  it('finds a task owner by id, and none for a missing or removed person', () => {
    expect(ownerOf(settings, 'carlos')?.name).toBe('Carlos');
    expect(ownerOf(settings, null)).toBeNull();
    expect(ownerOf(settings, 'gone')).toBeNull();
  });
});
