/**
 * The daily job: for each person it runs the date-based automations on what they can see, and
 * leaves them a reminder of what is due. A rule remembers the day it ran, so a project that
 * several people share is only handled once, whoever comes first. Trouble with one person's data
 * doesn't keep the others from getting theirs.
 */
export async function runMorning({ storage, push, files, rules, now = new Date() }) {
  const people = (await storage.accounts.list()).filter((account) => account.password && !account.disabled);
  const notified = new Set();
  let changed = 0;
  let failed = 0;
  for (const { id } of people) {
    try {
      const store = storage.open(id);
      const { collections } = await store.state(null);
      const changes = rules.morningChanges(collections, { me: id, now });
      if (!changes) continue;
      changed += changes.put.length;
      const result = await store.apply(changes);
      for (const other of result.notified) notified.add(other);
      if (changes.put.some((p) => p.c === 'inbox')) notified.add(id);
    } catch (err) {
      failed += 1;
      console.error('The daily job failed for one person:', err);
    }
  }
  if (push) await push.wake([...notified]);
  // Last, and each by itself: these can wait for the next daily job, the rest can't.
  for (const tidy of [() => files?.tidy(), () => storage.tidy()]) {
    try {
      await tidy();
    } catch (err) {
      console.error('Tidying up failed; the next daily job tries again:', err);
    }
  }
  return { people: people.length, changed, notified: notified.size, failed };
}
