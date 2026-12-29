// Addresses, and the open task as a step in the browser's history.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followHistory, hrefOf, navigate, parseRoute, showTask } from './router';
import { openTaskAtom } from './state';

/** A browser's window as far as its history goes: going back takes a moment, and says so afterwards. */
function fakeWindow() {
  const events = new EventTarget();
  const steps: { hash: string; state: unknown }[] = [{ hash: '#/work?owner=ana', state: null }];
  let at = 0;
  const say = (...names: string[]) => names.forEach((name) => events.dispatchEvent(new Event(name)));
  const push = (hash: string, state: unknown) => {
    steps.splice(at + 1, Infinity, { hash, state });
    at++;
  };
  const go = (by: number) =>
    setTimeout(() => {
      const from = steps[at].hash;
      if (!steps[at + by]) return;
      at += by;
      say('popstate', ...(steps[at].hash === from ? [] : ['hashchange']));
    });
  return {
    steps,
    where: () => ({ hash: steps[at].hash, step: at, of: steps.length }),
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    location: {
      get hash() {
        return steps[at].hash;
      },
      set hash(hash: string) {
        if (hash === steps[at].hash) return;
        push(hash, null);
        setTimeout(() => say('popstate', 'hashchange'));
      },
    },
    history: {
      get state() {
        return steps[at].state;
      },
      pushState: (state: unknown) => push(steps[at].hash, state),
      replaceState: (state: unknown) => void (steps[at] = { ...steps[at], state }),
      back: () => go(-1),
      forward: () => go(1),
    },
  };
}

let browser: ReturnType<typeof fakeWindow>;
let stop: () => void;
const left = vi.fn(() => void leftFrom.push(openTaskAtom.get()));
const leftFrom: (string | null)[] = [];
const moment = () => vi.runAllTimers();
const open = () => openTaskAtom.get();

beforeEach(() => {
  vi.useFakeTimers();
  browser = fakeWindow();
  vi.stubGlobal('window', browser);
  openTaskAtom.set(null);
  leftFrom.length = 0;
  stop = followHistory(left);
});
afterEach(() => {
  moment();
  stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('an open task', () => {
  it('closes with Back, on the page it was opened from, and opens again with Forward', () => {
    showTask('t1');
    expect(browser.where()).toEqual({ hash: '#/work?owner=ana', step: 1, of: 2 });
    browser.history.back();
    moment();
    expect([open(), browser.where().hash]).toEqual([null, '#/work?owner=ana']);
    browser.history.forward();
    moment();
    expect(open()).toBe('t1');
  });

  it('leaves no step behind when it is closed otherwise, so the next Back leaves the page as before', () => {
    for (const id of ['t1', 't2', 't3']) {
      showTask(id);
      showTask(null);
      moment();
    }
    expect([open(), browser.where()]).toEqual([null, { hash: '#/work?owner=ana', step: 0, of: 2 }]);
  });

  it('is one step however many are opened from one another', () => {
    showTask('t1');
    showTask('t2');
    expect([open(), browser.where().step]).toEqual(['t2', 1]);
    browser.history.back();
    moment();
    expect(open()).toBeNull();
  });

  it('is left behind when going to another page, and is there again when coming back', () => {
    showTask('t1');
    navigate({ page: 'settings' });
    moment();
    expect([open(), browser.where().hash]).toEqual([null, '#/settings']);
    browser.history.back();
    moment();
    expect([open(), browser.where().hash]).toEqual(['t1', '#/work?owner=ana']);
  });

  it('closes when going to the page it lies over', () => {
    showTask('t1');
    navigate({ page: 'work' }, 'owner=ana');
    moment();
    expect([open(), browser.where().step]).toEqual([null, 0]);
  });

  it('copes with what happens while the browser is still going back', () => {
    showTask('t1');
    showTask(null);
    showTask('t2');
    moment();
    expect([open(), browser.where().step]).toEqual(['t2', 1]);
    showTask(null);
    navigate({ page: 'report' });
    moment();
    expect([open(), browser.where().hash]).toEqual([null, '#/report']);
  });

  it('is open again after the page was reloaded', () => {
    showTask('t1');
    stop();
    openTaskAtom.set(null);
    stop = followHistory(left);
    expect([open(), leftFrom]).toEqual(['t1', []]);
  });

  it('is still there when it is said that it closes, so what is being typed can be saved', () => {
    showTask('t1');
    browser.history.back();
    moment();
    showTask('t2');
    navigate({ page: 'settings' });
    moment();
    showTask('t3');
    showTask(null); // Closed by hand, which takes the focus out of the field by itself.
    moment();
    expect(leftFrom).toEqual(['t1', 't2']);
  });
});

describe('addresses', () => {
  it('lead to their page and back', () => {
    for (const route of [{ page: 'home' }, { page: 'today', date: '2026-11-03' }, { page: 'review' }, { page: 'project', id: 'a b/c%' }] as const) {
      expect(parseRoute(hrefOf(route))).toEqual(route);
    }
  });

  it('that are broken still lead somewhere', () => {
    expect(parseRoute('#/projects/%')).toEqual({ page: 'project', id: '%' });
    expect(parseRoute('#/today/%E0%A4%A')).toEqual({ page: 'today', date: null });
    expect(parseRoute('#/%')).toEqual({ page: 'home' });
  });
});
