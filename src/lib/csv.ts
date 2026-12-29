// All tasks as a table, to open in Excel.

import type { DB } from '../types';
import { isoToKey } from './dates';
import { ownerOf, priorityOf, statusOf } from './logic';

export function taskRows(db: DB): (string | number | null)[][] {
  const { settings } = db;
  const projects = new Map(db.projects.map((p) => [p.id, p.name]));
  const groups = new Map(db.groups.map((g) => [g.id, g.name]));
  return [
    ['Project', 'Group', 'Task', 'Status', 'Priority', 'Owner', 'Progress %', 'Start', 'Due', 'Completed', 'Estimate (h)', 'Tags', 'Notes'],
    ...db.tasks.map((t) => [
      projects.get(t.projectId) ?? '',
      groups.get(t.groupId) ?? '',
      t.title,
      statusOf(settings, t.statusId).name,
      priorityOf(settings, t.priorityId)?.name ?? '',
      ownerOf(settings, t.ownerId)?.name ?? '',
      t.progress,
      t.startDate,
      t.dueDate,
      // The day it was here, not in London.
      t.completedAt ? isoToKey(t.completedAt) : null,
      t.estimateHours,
      t.tags.join(', '),
      t.notes,
    ]),
  ];
}
