export type ID = string;

export type StatusKind = 'todo' | 'active' | 'done';

/** A status, priority or person. `color` is a color token from lib/colors.ts (or any CSS color). */
export interface Label {
  id: string;
  name: string;
  color: string;
  kind?: StatusKind;
  /** For a person: the account they sign in with, if they have one. */
  account?: string | null;
}

/** A filtered list of tasks kept in the sidebar. `query` is the part after "?" in its address. */
export interface SavedView {
  id: string;
  name: string;
  query: string;
}

export interface Settings {
  statuses: Label[];
  /** Highest priority first. */
  priorities: Label[];
  /** People a task can belong to. */
  people: Label[];
  // The rest are personal preferences; the labels above are shared by everyone.
  views: SavedView[];
  /** Ids of starred projects; Project.favorite mirrors it. */
  favorites: string[];
  /** Ids of groups folded away on boards; Group.collapsed mirrors it. */
  collapsed: string[];
  /** Id of your own Inbox, where quick tasks go; null until you have one. */
  inboxProject: string | null;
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
  /** Ids of the accounts that can see it, sorted; null means everyone. */
  members: string[] | null;
  /** In a private project: the last day each automation for every project looked at it (see runOnDates). */
  checks: Record<ID, string>;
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
  /** Goes with the status (see subtaskStatus). */
  done: boolean;
  /** Null until someone sets one. */
  statusId: string | null;
  dueDate: string | null;
}

/** How often a task comes back once it is done. */
export interface Repeat {
  every: number;
  unit: 'day' | 'week' | 'month' | 'year';
  /** Day of the month to aim for, so a task due on the 31st returns there after a shorter month. */
  day?: number;
}

/** A file on a task. The server keeps this list; the contents only load when you open one. */
export interface TaskFile {
  id: ID;
  name: string;
  size: number;
  /** The account that added it, or null without accounts. */
  by: string | null;
  addedAt: string;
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
  /** The day you planned it for (shows on that day's Today page). Personal, so it is stored apart from the task. */
  plannedFor: string | null;
  estimateHours: number | null;
  tags: string[];
  notes: string;
  files: TaskFile[];
  subtasks: Subtask[];
  repeat: Repeat | null;
  order: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

/** Something someone wrote on a task as the work went on. */
export interface Update {
  id: ID;
  taskId: ID;
  /** Always the project of its task, because that decides who may see it. */
  projectId: ID;
  /** The account that wrote it, or null without accounts. */
  by: string | null;
  text: string;
  createdAt: string;
  /** Later than createdAt once the text was edited; moving the task doesn't count. */
  updatedAt: string;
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

// ---------- automations: "when this happens, do that"

export type Trigger =
  // Something changes on a task. A null value means "to anything".
  | { on: 'status'; value: string | null }
  | { on: 'priority'; value: string | null }
  | { on: 'owner'; value: string | null }
  | { on: 'group'; value: string | null }
  | { on: 'tag'; value: string }
  | { on: 'created' }
  | { on: 'subtasks-done' }
  // A day comes. Negative days are before the due date.
  | { on: 'due'; days: number }
  | { on: 'idle'; days: number }
  | { on: 'schedule'; every: 'day' | 'weekday' | 'week' | 'month'; day: number };

export type ConditionField = 'status' | 'priority' | 'owner' | 'group' | 'tag';

export interface Condition {
  field: ConditionField;
  /** False for "is not". */
  is: boolean;
  /** Null stands for "none", as in "has no owner". */
  value: string | null;
}

export type Action =
  | { do: 'status'; value: string }
  | { do: 'priority'; value: string | null }
  | { do: 'owner'; value: string | null }
  | { do: 'group'; value: string }
  | { do: 'add-tag'; value: string }
  | { do: 'remove-tag'; value: string }
  | { do: 'due'; days: number }
  | { do: 'subtasks'; titles: string[] }
  /** `to` is a person's id, or "owner" for whoever the task belongs to. */
  | { do: 'notify'; to: string; text: string }
  | { do: 'create'; title: string; groupId: string | null; ownerId: string | null; priorityId: string | null; dueInDays: number | null };

export interface Automation {
  id: ID;
  /** Null means it applies to every project. */
  projectId: ID | null;
  enabled: boolean;
  when: Trigger;
  if: Condition[];
  then: Action[];
  /** The first day a date-based automation is for, so switching one on doesn't change a pile of tasks at once. */
  since: string | null;
  /** The last day a date-based automation looked at, except in private projects (see Project.checks). */
  checkedOn: string | null;
  runs: number;
  lastRunAt: string | null;
  order: number;
  createdAt: string;
  updatedAt: string;
}

export interface Notice {
  id: ID;
  kind: 'assigned' | 'status' | 'update' | 'shared' | 'automation' | 'due';
  text: string;
  at: string;
  taskId: ID | null;
  projectId: ID | null;
  /** The account that caused it, or null. */
  from: string | null;
  read: boolean;
}

export interface DB {
  settings: Settings;
  timer: Timer | null;
  projects: Project[];
  groups: Group[];
  tasks: Task[];
  updates: Update[];
  automations: Automation[];
  activities: Activity[];
  routines: Routine[];
  inbox: Notice[];
  /** Date -> ids of the routines checked off that day. */
  routineChecks: Record<string, string[]>;
  /** Date -> that day's notes. */
  dayNotes: Record<string, string>;
  /** Task id -> the day it is planned for; null once taken off a plan. Task.plannedFor mirrors it. */
  plans: Record<ID, string | null>;
  /** Task id -> the day you last kept it as it is, in a review (see lib/review.ts). */
  kept: Record<ID, string>;
}

export interface EntityMap {
  projects: Project;
  groups: Group;
  tasks: Task;
  updates: Update;
  automations: Automation;
  activities: Activity;
  routines: Routine;
  inbox: Notice;
}

export type EntityCollection = keyof EntityMap;

/** How data travels to the server: every collection is a list of records with an id. */
export type WireCollection = EntityCollection | 'meta' | 'routineChecks' | 'dayNotes' | 'plans' | 'kept';
export type WireRecord = { id: string };
export type RawRecord = { id: string } & Record<string, unknown>;
export type RawCollections = Partial<Record<WireCollection, RawRecord[]>>;

export interface Put {
  c: WireCollection;
  /** The whole record, or with `patch` its id and the fields to change. */
  d: WireRecord;
  /** Changes single fields of a record that exists. One that was deleted meanwhile stays deleted. */
  patch?: true;
}

export interface Changes {
  put: Put[];
  del: { c: WireCollection; id: string }[];
  /** Notifications for other people's accounts. */
  notify?: { to: string; d: Notice }[];
}

export interface StorageInfo {
  kind: string;
  location: string | null;
}

export type ServerState = { version: string } & (
  | { unchanged: true }
  | { unchanged?: false; changes: Changes }
  | { unchanged?: false; changes?: undefined; collections: RawCollections; storage: StorageInfo }
);

/** What a write was based on and what it made; they tell whether someone else saved in between. */
export interface SaveResult {
  base: string | null;
  version: string;
  /** Records it couldn't change: they were deleted, or are no longer shared with you. */
  refused?: { c: WireCollection; id: string }[];
}

export interface BackupInfo {
  id: string;
  kind: 'daily' | 'before-import' | 'before-restore' | 'manual' | 'other';
  savedAt: string;
  counts: Partial<Record<WireCollection, number>>;
}

export interface User {
  id: string;
  name: string;
  login: string;
  role: 'admin' | 'member';
}

/** Someone who can sign in. Only admins get the optional details. */
export interface Account {
  id: string;
  name: string;
  disabled: boolean;
  login?: string;
  role?: User['role'];
  /** Invited, but hasn't chosen a password yet. */
  waiting?: boolean;
  linkExpires?: string | null;
  seenAt?: string | null;
}

export interface SessionInfo {
  /** False on your own computer, where there is one user and no sign-in. */
  accounts: boolean;
  user: User | null;
  /** Set while there is no account yet. */
  setup: { codeNeeded: boolean } | null;
  configError: string | null;
  /** The largest file a task can get; null when there is nowhere to keep files yet. */
  maxFileBytes: number | null;
}
