// Keeps edits on the Settings page that aren't saved yet when the settings change meanwhile: in
// another dialog, in another tab, or because someone else changed them.

import type { Label, Settings } from '../types';
import { onlyChanged, sameValue } from './wire';

/** Puts what was edited, from `base` to `draft`, on top of what the settings are by now. */
export function rebase(base: Settings, draft: Settings, current: Settings): Settings {
  const { weekStartsOn, dailyGoalMinutes } = draft;
  return {
    ...current,
    ...onlyChanged(base, { weekStartsOn, dailyGoalMinutes }),
    statuses: rebaseLabels(base.statuses, draft.statuses, current.statuses),
    priorities: rebaseLabels(base.priorities, draft.priorities, current.priorities),
    people: rebaseLabels(base.people, draft.people, current.people),
  };
}

/** The same for one list. A label that was removed elsewhere stays removed, also when it was edited here. */
function rebaseLabels(base: Label[], draft: Label[], current: Label[]): Label[] {
  if (sameValue(base, draft)) return current;
  const before = new Map(base.map((l) => [l.id, l]));
  const now = new Map(current.map((l) => [l.id, l]));
  const edited = new Map<string, Label>();
  for (const label of draft) {
    const was = before.get(label.id);
    const is = now.get(label.id);
    if (!was) edited.set(label.id, label);
    else if (is) edited.set(label.id, { ...is, ...onlyChanged(was, label) });
  }
  const isNew = (l: Label) => !before.has(l.id) && !edited.has(l.id);
  const inBoth = (labels: Label[], other: Label[]) => labels.map((l) => l.id).filter((id) => other.some((o) => o.id === id));
  const reordered = !sameValue(inBoth(base, draft), inBoth(draft, base));
  if (reordered) return [...edited.values(), ...current.filter(isNew)];
  return [...current.filter((l) => edited.has(l.id) || isNew(l)).map((l) => edited.get(l.id) ?? l), ...[...edited.values()].filter((l) => !now.has(l.id))];
}
