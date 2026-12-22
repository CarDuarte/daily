/**
 * The daily job: for each person it runs the date-based automations on what they can see, and
 * leaves them a reminder of what is due. A rule remembers the day it ran, so a project that
 * several people share is only handled once, whoever comes first.
 */
export async function runMorning({ storage, push, rules, now = new Date() }) {
  const people = (await storage.accounts.list()).filter((account) => account.password && !account.disabled);
  const notified = new Set();
  let changed = 0;
  for (const { id } of people) {
    const store = storage.open(id);
    const { collections } = await store.state(null);
    const changes = rules.morningChanges(collections, { me: id, accounts: people.map((p) => p.id), now });
    if (!changes) continue;
    changed += changes.put.length;
    const result = await store.apply(changes);
    for (const other of result.notified) notified.add(other);
    if (changes.put.some((p) => p.c === 'inbox')) notified.add(id);
  }
  await storage.tidy();
  if (push) await push.wake([...notified]);
  return { people: people.length, changed, notified: notified.size };
}
