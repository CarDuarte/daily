/** A row in a list of tasks. A task can have several, each in another section, such as under each of its tags. */
export interface Row {
  /** The task's id. */
  id: string;
  section?: string;
}

/**
 * The tasks from one row to another, for Shift+click. `rows` are in the order they are shown. When
 * the first row isn't there any more, it is just the second.
 */
export function tasksBetween(rows: Row[], from: Row | null, to: Row): string[] {
  const at = (row: Row | null) => rows.findIndex((r) => r.id === row?.id && r.section === row.section);
  const [first, last] = [at(from), at(to)].sort((a, b) => a - b);
  return first < 0 ? [to.id] : [...new Set(rows.slice(first, last + 1).map((r) => r.id))];
}
