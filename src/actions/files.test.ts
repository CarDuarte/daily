// Adding files when the connection, the server or the person gets in between.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../sync/sync', () => ({ sync: vi.fn(async () => undefined), waitingCount: vi.fn(() => 0) }));

let files: typeof import('./files');
let state: typeof import('../state');
let api: (typeof import('../sync/api'))['api'];
let ApiError: (typeof import('../sync/api'))['ApiError'];
let sent: string[];

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  [files, state] = await Promise.all([import('./files'), import('../state')]);
  ({ api, ApiError } = await import('../sync/api'));
  state.sessionAtom.set({ accounts: true, user: null, setup: null, configError: null, maxFileBytes: 100 });
  sent = [];
  vi.spyOn(api, 'startFile').mockImplementation(async (_, name) => (sent.push(`start ${name}`), { id: 'f1', partBytes: 10 }));
  vi.spyOn(api, 'sendPart').mockImplementation(async (_, index, part) => (sent.push(`part ${index} ${part.size}`), { ok: true }));
  vi.spyOn(api, 'finishFile').mockImplementation(async () => (sent.push('finish'), { base: '1', version: '2' }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const file = (size: number, name = 'a.pdf') => new File([new Uint8Array(size)], name);
const uploads = () => state.uploadsAtom.get();
const messages = () => state.toastsAtom.get().map((t) => t.message).join('\n');
const lost = () => new ApiError('Could not reach the server.', 0);

describe('adding files', () => {
  it('sends each in parts, one after the other', async () => {
    await files.addFiles('t', [file(25), file(5, 'b.pdf')]);
    expect(sent).toEqual(['start a.pdf', 'part 0 10', 'part 1 10', 'part 2 5', 'finish', 'start b.pdf', 'part 0 5', 'finish']);
    expect(uploads()).toEqual([]);
  });

  it('tries a part again when the connection drops for a moment', async () => {
    vi.mocked(api.sendPart).mockRejectedValueOnce(lost()).mockRejectedValueOnce(new ApiError('Bad gateway', 502));
    const done = files.addFiles('t', [file(10)]);
    await vi.advanceTimersByTimeAsync(6000);
    await done;
    expect(sent).toEqual(['start a.pdf', 'part 0 10', 'finish']);
    expect(uploads()).toEqual([]);
  });

  it('gives up after a few tries, and says that the file wasn’t added', async () => {
    vi.mocked(api.sendPart).mockRejectedValue(lost());
    const done = files.addFiles('t', [file(10), file(5, 'b.pdf')]);
    await vi.advanceTimersByTimeAsync(20_000);
    await done;
    expect(api.sendPart).toHaveBeenCalledTimes(6);
    expect(uploads().map((u) => [u.name, u.problem])).toEqual([['a.pdf', 'Could not reach the server.'], ['b.pdf', 'Could not reach the server.']]);
  });

  it('doesn’t try again when the answer is no', async () => {
    vi.mocked(api.startFile).mockRejectedValueOnce(new ApiError('The file storage is full (900 MB).', 413, true));
    await files.addFiles('t', [file(10), file(5, 'b.pdf')]);
    expect(uploads().map((u) => [u.name, u.problem])).toEqual([['a.pdf', 'The file storage is full (900 MB).']]);
    expect(sent).toEqual(['start b.pdf', 'part 0 5', 'finish']);
  });

  it('stops when it is cancelled', async () => {
    vi.mocked(api.sendPart).mockImplementationOnce(async () => {
      files.dropUpload(uploads()[0].id);
      return { ok: true };
    });
    await files.addFiles('t', [file(25)]);
    expect(sent).toEqual(['start a.pdf']);
    expect(uploads()).toEqual([]);
  });

  it('waits for a task that isn’t on the server yet', async () => {
    const { waitingCount } = await import('../sync/sync');
    vi.mocked(waitingCount).mockReturnValueOnce(1);
    await files.addFiles('t', [file(10)]);
    expect(sent).toEqual([]);
    expect(uploads()[0].problem).toMatch(/no connection/);
  });

  it('leaves out what is too large or empty, and says why', async () => {
    await files.addFiles('t', [file(101, 'movie.mp4'), file(0, 'nothing.txt'), file(5)]);
    expect(sent).toEqual(['start a.pdf', 'part 0 5', 'finish']);
    expect(messages()).toMatch(/“movie.mp4” is too large/);
    expect(messages()).toMatch(/“nothing.txt” is empty/);
  });
});

describe('files that would reach more people', () => {
  const setUp = async () => {
    const { buildSeed } = await import('../lib/logic');
    const db = buildSeed('2026-11-03');
    const [inbox, tour] = db.projects;
    const file = (name: string) => ({ id: name, name, size: 1, by: 'me', addedAt: '2026-11-03T10:00:00.000Z' });
    const tasks = db.tasks.map((t, i) => (i < 2 ? { ...t, files: [file(`${i}.pdf`)] } : t));
    state.dbAtom.set({ ...db, tasks, projects: [inbox, { ...tour, members: ['me'] }] });
    state.sessionAtom.set({ ...state.sessionAtom.get()!, user: { id: 'me', name: 'Me', login: 'me', role: 'admin' } });
    state.accountsAtom.set([{ id: 'me', name: 'Me', disabled: false }, { id: 'eva', name: 'Eva', disabled: false }]);
    return tasks;
  };
  /** Asks, answers with `yes`, and returns what was asked and decided. */
  const ask = async (tasks: Parameters<typeof files.mayReach>[0], members: string[] | null, yes = true) => {
    const decision = files.mayReach(tasks, members);
    const request = state.confirmAtom.get();
    request?.resolve(yes);
    return [request?.message ?? null, await decision];
  };

  it('are named first, with who will be able to open them', async () => {
    const tasks = await setUp();
    expect(await ask(tasks, null)).toEqual(['Everyone who can sign in will be able to open “0.pdf”, “1.pdf”.', true]);
    expect(await ask([tasks[0]], ['eva', 'me'], false)).toEqual(['Eva will be able to open “0.pdf”.', false]);
  });

  it('need no question when nobody new sees them, or there are none', async () => {
    const tasks = await setUp();
    expect(await ask(tasks, ['me'])).toEqual([null, true]);
    expect(await ask(tasks.slice(2), null)).toEqual([null, true]);
    state.dbAtom.set({ ...state.dbAtom.get()!, projects: state.dbAtom.get()!.projects.map((p) => ({ ...p, members: null })) });
    expect(await ask(tasks, ['me', 'eva'])).toEqual([null, true]);
  });
});
