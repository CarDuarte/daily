export type ID = string;

export type StatusKind = 'todo' | 'active' | 'done';

/** A status, priority or person. `color` is a color token from lib/colors.ts (or any CSS color). */
export interface Label {
  id: string;
  name: string;
  color: string;
  kind?: StatusKind;
}

export interface Settings {
  statuses: Label[];
  /** Highest priority first. */
  priorities: Label[];
  /** People a task can belong to. */
  people: Label[];
  weekStartsOn: 0 | 1;
  dailyGoalMinutes: number;
}

export type ProjectStatus = 'active' | 'on_hold' | 'completed' | 'archived';

export interface Project {
  id: ID;
  name: string;
  description: string;
  color: string;
  icon: string;
  status: ProjectStatus;
  startDate: string | null;
  dueDate: string | null;
  progressMode: 'auto' | 'manual';
  manualProgress: number;
  favorite: boolean;
  order: number;
  createdAt: string;
  updatedAt: string;
}

export interface Group {
  id: ID;
  projectId: ID;
  name: string;
  color: string;
  order: number;
  collapsed: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Subtask {
  id: string;
  title: string;
  done: boolean;
}

export interface Task {
  id: ID;
  projectId: ID;
  groupId: ID;
  title: string;
  statusId: string;
  priorityId: string | null;
  /** The person responsible for the task (an id from settings.people). */
  ownerId: string | null;
  progress: number;
  startDate: string | null;
  dueDate: string | null;
  /** The day this task is planned for (shows on that day's Today page). */
  plannedFor: string | null;
  estimateHours: number | null;
  tags: string[];
  notes: string;
  subtasks: Subtask[];
  order: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface Activity {
  id: ID;
  date: string;
  startTime: string | null;
  minutes: number;
  title: string;
  projectId: ID | null;
  taskId: ID | null;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface Routine {
  id: ID;
  name: string;
  /** Days of the week it applies to, 0 = Sunday. */
  days: number[];
  color: string;
  order: number;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Timer {
  title: string;
  projectId: ID | null;
  taskId: ID | null;
  startedAt: string;
}

export interface DB {
  settings: Settings;
  timer: Timer | null;
  projects: Project[];
  groups: Group[];
  tasks: Task[];
  activities: Activity[];
  routines: Routine[];
  /** Date -> ids of the routines checked off that day. */
  routineChecks: Record<string, string[]>;
  /** Date -> that day's notes. */
  dayNotes: Record<string, string>;
}

export type EntityCollection = 'projects' | 'groups' | 'tasks' | 'activities' | 'routines';

export interface EntityMap {
  projects: Project;
  groups: Group;
  tasks: Task;
  activities: Activity;
  routines: Routine;
}

/** How data travels to the server: every collection is a list of records with an id. */
export type WireCollection = EntityCollection | 'meta' | 'routineChecks' | 'dayNotes';
export type WireRecord = { id: string };
export type RawRecord = { id: string } & Record<string, unknown>;

export interface Changes {
  put: { c: WireCollection; d: WireRecord }[];
  del: { c: WireCollection; id: string }[];
}

export interface StorageInfo {
  kind: string;
  location: string | null;
}

export interface ServerState {
  collections: Partial<Record<WireCollection, RawRecord[]>>;
  storage: StorageInfo;
}

export interface SessionInfo {
  authRequired: boolean;
  authenticated: boolean;
  configError: string | null;
}
