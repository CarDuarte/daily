// Stopping the timer, also one that somebody forgot.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSeed } from '../lib/logic';
import { applyChanges } from '../lib/wire';
import type { Changes, SessionInfo } from '../types';

vi.mock('../sync/sync', async () => {
  const { dbAtom } = await import('../state');
  return { lastRefresh: () => 0, save: (changes: Changes) => dbAtom.set(applyChanges(dbAtom.get()!, changes)) };
});

const { stopTimer } = await import('./time');
const { undo } = await import('./store');
const { activityDialogAtom, dbAtom, sessionAtom } = await import('../state');

const session: SessionInfo = { accounts: false, user: { id: 'owner', name: '', login: '', role: 'admin' }, setup: null, configError: null, maxFileBytes: null };
const START = new Date(2026, 10, 3, 9, 15);
const db = () => dbAtom.get()!;
const after = (minutes: number) => vi.setSystemTime(START.getTime() + minutes * 60_000);

beforeEach(() => {
  vi.useFakeTimers();
  sessionAtom.set(session);
  activityDialogAtom.set(null);
  dbAtom.set({ ...buildSeed('2026-11-03'), timer: { startedAt: START.toISOString(), title: 'Server room', projectId: null, taskId: null } });
});
afterEach(() => vi.useRealTimers());

describe('stopping the timer', () => {
  it('logs the time on the day it started', () => {
    after(95);
    expect(stopTimer()).toMatchObject({ date: '2026-11-03', startTime: '09:15', minutes: 95, title: 'Server room' });
    expect([db().timer, db().activities.length, activityDialogAtom.get()]).toEqual([null, 1, null]);
  });

  it('asks how long it really was after more than 12 hours, and logs nothing by itself', () => {
    after(12 * 60);
    expect(stopTimer()?.minutes).toBe(720);
    undo();
    after(72 * 60 + 1);
    expect(stopTimer()).toBeNull();
    expect([db().timer?.title, db().activities]).toEqual(['Server room', []]);
    expect(activityDialogAtom.get()).toEqual({ defaults: { date: '2026-11-03', startTime: '09:15', title: 'Server room', projectId: null, taskId: null }, forgotten: 4321 });
  });

  it('logs what someone says then, and brings the timer back with undo', () => {
    after(72 * 60);
    expect(stopTimer({ minutes: 150, title: 'Moved a rack' })).toMatchObject({ date: '2026-11-03', minutes: 150, title: 'Moved a rack' });
    expect(db().timer).toBeNull();
    undo();
    expect([db().timer?.title, db().activities]).toEqual(['Server room', []]);
  });
});
