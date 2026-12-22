// "When this happens, do that": the list of automations and the form to build one.

import { useState, type ReactNode } from 'react';
import { ArrowLeft, Pencil, Plus, Trash2, TriangleAlert, X, Zap } from 'lucide-react';
import { deleteAutomation, saveAutomation, toast } from '../actions';
import { describeAutomation, isDateBased, sentence } from '../lib/automations';
import { formatTimestamp, WEEKDAY_NAMES } from '../lib/dates';
import { byOrder, firstOfKind } from '../lib/logic';
import { automationsAtom, sessionAtom, useAtom, useDb } from '../state';
import type { Action, Automation, Condition, ConditionField, DB, Trigger } from '../types';
import { TagSuggestions } from './Selection';
import { EmptyState, Modal } from './ui';

type Draft = Pick<Automation, 'projectId' | 'when' | 'if' | 'then'> & { id?: string };
type View = { show: 'list' } | { show: 'recipes' } | { show: 'build'; draft: Draft };

export function AutomationsHost() {
  const scope = useAtom(automationsAtom);
  return scope ? <AutomationsDialog key={scope} projectId={scope === 'all' ? null : scope} /> : null;
}

function AutomationsDialog({ projectId }: { projectId: string | null }) {
  const db = useDb();
  const [view, setView] = useState<View>({ show: 'list' });
  const project = db.projects.find((p) => p.id === projectId);
  const close = () => automationsAtom.set(null);
  const back = () => setView({ show: 'list' });
  const title = view.show === 'list' ? (project ? `Automations in ${project.name}` : 'Automations') : view.show === 'recipes' ? 'New automation' : view.draft.id ? 'Edit automation' : 'New automation';

  if (view.show === 'build') return <Builder title={title} initial={view.draft} onBack={back} onClose={close} />;
  return (
    <Modal
      title={title}
      onClose={close}
      width={680}
      footer={
        view.show === 'list' ? (
          <>
            <span className="spacer" />
            <button type="button" className="btn primary" onClick={() => setView({ show: 'recipes' })}>
              <Plus size={15} aria-hidden="true" /> New automation
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn" onClick={back}>
              <ArrowLeft size={15} aria-hidden="true" /> Back
            </button>
            <span className="spacer" />
            <button type="button" className="btn primary" onClick={() => setView({ show: 'build', draft: emptyDraft(projectId) })}>
              Start from scratch
            </button>
          </>
        )
      }
    >
      {view.show === 'list' ? (
        <RuleList projectId={projectId} onEdit={({ id, projectId: p, when, if: conditions, then }) => setView({ show: 'build', draft: { id, projectId: p, when, if: conditions, then } })} />
      ) : (
        <Recipes projectId={projectId} onPick={(draft) => setView({ show: 'build', draft })} />
      )}
    </Modal>
  );
}

// ---------- list

function RuleList({ projectId, onEdit }: { projectId: string | null; onEdit: (rule: Automation) => void }) {
  const db = useDb();
  const everywhere = db.automations.filter((a) => a.projectId === null).sort(byOrder);
  const sections = db.projects
    .filter((p) => projectId === null || p.id === projectId)
    .sort(byOrder)
    .map((p) => ({ key: p.id, title: p.name, rules: db.automations.filter((a) => a.projectId === p.id).sort(byOrder) }))
    .concat({ key: 'all', title: 'In every project', rules: everywhere })
    .filter((s) => s.rules.length);
  if (!sections.length) {
    return (
      <EmptyState icon={<Zap size={28} />} title="Let Daily do the routine parts">
        For example: when a task is done, move it to another group; when one gets stuck, notify its owner; every Monday, create the backup check.
      </EmptyState>
    );
  }
  return (
    <div className="rules">
      {sections.map((s) => (
        <section key={s.key}>
          {(sections.length > 1 || projectId === null) && <h3 className="sub-head">{s.title}</h3>}
          <ul>
            {s.rules.map((rule) => (
              <Rule key={rule.id} rule={rule} db={db} onEdit={() => onEdit(rule)} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Rule({ rule, db, onEdit }: { rule: Automation; db: DB; onEdit: () => void }) {
  const description = describeAutomation(rule, db);
  return (
    <li className={`rule${rule.enabled ? '' : ' off'}`}>
      <input
        type="checkbox"
        role="switch"
        className="switch"
        checked={rule.enabled}
        onChange={(e) => saveAutomation({ id: rule.id, when: rule.when, then: rule.then, enabled: e.target.checked })}
        aria-label={`${rule.enabled ? 'Turn off' : 'Turn on'}: ${sentence(description)}`}
      />
      <div className="grow min0">
        <p className="rule-text">
          <strong>{description.when}</strong>
          {description.conditions.length > 0 && <span>, if {description.conditions.join(' and ')}</span>}
          <span className="rule-then">{description.actions.join(', and ')}</span>
        </p>
        {description.broken ? (
          <p className="small tone-overdue">
            <TriangleAlert size={13} aria-hidden="true" /> Uses something that was deleted. Edit it to choose something else.
          </p>
        ) : (
          <p className="small muted">
            {rule.runs ? `Ran ${rule.runs === 1 ? 'once' : `${rule.runs} times`}, last on ${formatTimestamp(rule.lastRunAt!)}` : 'Hasn’t run yet'}
          </p>
        )}
      </div>
      <button type="button" className="icon-btn sm" onClick={onEdit} aria-label={`Edit: ${sentence(description)}`}>
        <Pencil size={15} />
      </button>
      <button type="button" className="icon-btn sm" onClick={() => deleteAutomation(rule.id)} aria-label={`Delete: ${sentence(description)}`}>
        <Trash2 size={15} />
      </button>
    </li>
  );
}

// ---------- recipes

const emptyDraft = (projectId: string | null): Draft => ({ projectId, when: { on: 'status', value: null }, if: [], then: [] });

function recipesFor(db: DB, projectId: string | null, accounts: boolean): Draft[] {
  const { settings } = db;
  const done = firstOfKind(settings, 'done')?.id;
  const stuck = settings.statuses.find((s) => s.id === 'stuck' || /stuck|block|wait/i.test(s.name))?.id ?? firstOfKind(settings, 'active')?.id;
  const high = settings.priorities[Math.min(1, settings.priorities.length - 1)]?.id;
  const groups = db.groups.filter((g) => g.projectId === projectId).sort(byOrder);
  const last = groups.length > 1 ? groups.at(-1) : undefined;
  const target = projectId ?? db.projects.filter((p) => p.status === 'active').sort(byOrder)[0]?.id ?? null;
  const tellOwner: Action = { do: 'notify', to: 'owner', text: '' };
  const recipe = (when: Trigger, then: Action[], conditions: Condition[] = [], where = projectId): Draft => ({ projectId: where, when, if: conditions, then });
  return [
    ...(done && last ? [recipe({ on: 'status', value: done }, [{ do: 'group', value: last.id }])] : []),
    ...(stuck && high ? [recipe({ on: 'status', value: stuck }, [{ do: 'priority', value: high }, ...(accounts ? [tellOwner] : [])])] : []),
    recipe({ on: 'due', days: -2 }, [tellOwner]),
    ...(high ? [recipe({ on: 'due', days: 1 }, [{ do: 'priority', value: high }])] : []),
    recipe({ on: 'idle', days: 14 }, [tellOwner, { do: 'add-tag', value: 'forgotten' }]),
    recipe({ on: 'owner', value: null }, [{ do: 'due', days: 7 }]),
    recipe({ on: 'created' }, [{ do: 'subtasks', titles: ['Prepare', 'Do it', 'Tell everyone'] }]),
    ...(target ? [recipe({ on: 'schedule', every: 'week', day: 1 }, [{ do: 'create', title: 'Check the backups', groupId: null, ownerId: null, priorityId: null, dueInDays: 0 }], [], target)] : []),
  ];
}

function Recipes({ projectId, onPick }: { projectId: string | null; onPick: (draft: Draft) => void }) {
  const db = useDb();
  const accounts = useAtom(sessionAtom)?.accounts ?? false;
  return (
    <>
      <p className="hint">Pick one to start from. You can change every part of it before saving.</p>
      <ul className="recipes">
        {recipesFor(db, projectId, accounts).map((draft) => {
          const { when, actions } = describeAutomation(draft, db);
          return (
            <li key={`${when}${actions.join()}`}>
              <button type="button" className="recipe" onClick={() => onPick(draft)}>
                <Zap size={16} aria-hidden="true" />
                <span>
                  <strong>{when}</strong>
                  <span className="rule-then">{actions.join(', and ')}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

// ---------- builder

const TRIGGERS: [Trigger['on'], string][] = [
  ['status', 'the status changes to'],
  ['priority', 'the priority changes to'],
  ['owner', 'a task is assigned to'],
  ['group', 'a task moves to the group'],
  ['tag', 'this tag is added'],
  ['created', 'a task is created'],
  ['subtasks-done', 'all subtasks are done'],
  ['due', 'a due date comes up'],
  ['idle', 'nothing happens on a task for'],
  ['schedule', 'a day comes'],
];

const ACTIONS: [Action['do'], string][] = [
  ['status', 'set the status to'],
  ['priority', 'set the priority to'],
  ['owner', 'assign it to'],
  ['group', 'move it to the group'],
  ['due', 'make it due'],
  ['add-tag', 'add the tag'],
  ['remove-tag', 'remove the tag'],
  ['subtasks', 'add subtasks'],
  ['notify', 'notify'],
  ['create', 'create a task'],
];

const DUE_OFFSETS = [-7, -3, -2, -1, 0, 1, 3, 7];
const dueOffsetName = (n: number) => (n === 0 ? 'on that day' : `${Math.abs(n)} day${Math.abs(n) === 1 ? '' : 's'} ${n < 0 ? 'before' : 'after'}`);

interface Choice {
  value: string;
  label: string;
}

function Builder({ title, initial, onBack, onClose }: { title: string; initial: Draft; onBack: () => void; onClose: () => void }) {
  const db = useDb();
  const { settings } = db;
  const [draft, setDraft] = useState(initial);
  const patch = (next: Partial<Draft>) => setDraft((d) => ({ ...d, ...next }));
  const groups = db.groups.filter((g) => g.projectId === draft.projectId).sort(byOrder);
  const projects = db.projects.filter((p) => p.status !== 'archived' || p.id === draft.projectId).sort(byOrder);
  const scheduled = draft.when.on === 'schedule';

  const choices: Record<Exclude<ConditionField, 'tag'>, Choice[]> = {
    status: settings.statuses.map((s) => ({ value: s.id, label: s.name })),
    priority: settings.priorities.map((p) => ({ value: p.id, label: p.name })),
    owner: settings.people.map((p) => ({ value: p.id, label: p.name })),
    group: groups.map((g) => ({ value: g.id, label: g.name })),
  };
  const firstOf = (field: ConditionField) => (field === 'tag' ? '' : choices[field][0]?.value ?? '');

  /** A value to choose from, or a tag to type. "none" and "anything" are stored as null. */
  const value = (field: ConditionField, current: string | null, onChange: (value: string | null) => void, nullLabel?: string) =>
    field === 'tag' ? (
      <input className="input sm" list="all-tags" value={current ?? ''} placeholder="tag" aria-label="Tag" onChange={(e) => onChange(e.target.value.replace(/^#/, ''))} />
    ) : (
      <Choose
        value={current}
        choices={current !== null && !choices[field].some((c) => c.value === current) ? [...choices[field], { value: current, label: '(deleted)' }] : choices[field]}
        nullLabel={nullLabel}
        label={field}
        onChange={onChange}
      />
    );

  const newTrigger = (on: Trigger['on']): Trigger => {
    if (on === 'due') return { on, days: 0 };
    if (on === 'idle') return { on, days: 14 };
    if (on === 'schedule') return { on, every: 'week', day: 1 };
    if (on === 'created' || on === 'subtasks-done') return { on };
    return on === 'tag' ? { on, value: '' } : { on, value: on === 'group' ? firstOf('group') : null };
  };
  const newAction = (kind: Action['do']): Action => {
    if (kind === 'due') return { do: kind, days: 7 };
    if (kind === 'subtasks') return { do: kind, titles: [] };
    if (kind === 'notify') return { do: kind, to: scheduled ? firstOf('owner') : 'owner', text: '' };
    if (kind === 'create') return { do: kind, title: '', groupId: null, ownerId: null, priorityId: null, dueInDays: null };
    if (kind === 'add-tag' || kind === 'remove-tag') return { do: kind, value: '' };
    return { do: kind, value: firstOf(kind) };
  };

  const withProject = (id: string | null): Partial<Draft> => ({
    projectId: id,
    // Groups belong to a project, so parts about one don't carry over to another.
    when: draft.when.on === 'group' && id !== draft.projectId ? newTrigger('created') : draft.when,
    if: draft.if.filter((c) => c.field !== 'group' || id === draft.projectId),
    then: draft.then.filter((a) => a.do !== 'group' || id === draft.projectId).map((a) => (a.do === 'create' ? { ...a, groupId: null } : a)),
  });
  const setWhen = (when: Trigger) =>
    patch({ when, ...(when.on === 'schedule' && { if: [], then: draft.then.filter((a) => a.do === 'create' || a.do === 'notify') }) });
  const setAction = (i: number, action: Action) => patch({ then: draft.then.map((a, j) => (j === i ? action : a)) });
  const setCondition = (i: number, condition: Condition) => patch({ if: draft.if.map((c, j) => (j === i ? condition : c)) });

  const available = ACTIONS.filter(([kind]) => (scheduled ? kind === 'create' || kind === 'notify' : kind !== 'group' || groups.length > 0));
  const problem = problemWith(draft);
  const description = describeAutomation(draft, db);

  const save = () => {
    if (problem) return;
    const tidy = (action: Action): Action => {
      if (action.do === 'subtasks') return { ...action, titles: action.titles.map((t) => t.trim()).filter(Boolean) };
      return action.do === 'add-tag' || action.do === 'remove-tag' ? { ...action, value: action.value.trim() } : action;
    };
    saveAutomation({ ...draft, then: draft.then.map(tidy) });
    toast(draft.id ? 'Automation saved.' : isDateBased(draft) ? 'Automation added. It runs each morning, starting tomorrow.' : 'Automation added. It works from now on.');
    onBack();
  };

  const { when } = draft;
  return (
    <Modal
      title={title}
      onClose={onClose}
      width={680}
      footer={
        <>
          <button type="button" className="btn" onClick={onBack}>
            <ArrowLeft size={15} aria-hidden="true" /> Back
          </button>
          <span className="spacer" />
          <button type="button" className="btn primary" disabled={problem !== null} onClick={save}>
            Save automation
          </button>
        </>
      }
    >
      <div className="builder">
        <TagSuggestions tasks={db.tasks} />
        <Part name="Where">
          <div className="builder-row">
            <Choose
              value={draft.projectId}
              choices={projects.map((p) => ({ value: p.id, label: `${p.icon} ${p.name}` }))}
              nullLabel="Every project"
              label="Project"
              onChange={(id) => patch(withProject(id))}
            />
          </div>
        </Part>

        <Part name="When">
          <div className="builder-row">
            <Choose
              value={when.on}
              choices={TRIGGERS.filter(([on]) => on !== 'group' || groups.length > 0).map(([v, label]) => ({ value: v, label }))}
              label="When"
              onChange={(on) => setWhen(newTrigger(on as Trigger['on']))}
            />
            {(when.on === 'status' || when.on === 'priority') && value(when.on, when.value, (v) => setWhen({ ...when, value: v }), 'anything')}
            {when.on === 'owner' && value('owner', when.value, (v) => setWhen({ ...when, value: v }), 'anyone')}
            {when.on === 'group' && value('group', when.value, (v) => setWhen({ ...when, value: v }), 'any other')}
            {when.on === 'tag' && value('tag', when.value, (v) => setWhen({ ...when, value: v ?? '' }))}
            {when.on === 'due' && (
              <Choose value={String(when.days)} choices={DUE_OFFSETS.map((n) => ({ value: String(n), label: dueOffsetName(n) }))} label="Which day" onChange={(v) => setWhen({ ...when, days: Number(v) })} />
            )}
            {when.on === 'idle' && <Days value={when.days} min={1} onChange={(days) => setWhen({ ...when, days })} />}
            {when.on === 'schedule' && (
              <>
                <Choose
                  value={when.every}
                  choices={[
                    { value: 'day', label: 'every day' },
                    { value: 'weekday', label: 'every weekday' },
                    { value: 'week', label: 'every week on' },
                    { value: 'month', label: 'every month on day' },
                  ]}
                  label="How often"
                  onChange={(every) => setWhen({ on: 'schedule', every: every as typeof when.every, day: 1 })}
                />
                {when.every === 'week' && (
                  <Choose value={String(when.day)} choices={WEEKDAY_NAMES.map((name, i) => ({ value: String(i), label: name }))} label="Weekday" onChange={(v) => setWhen({ ...when, day: Number(v) })} />
                )}
                {when.every === 'month' && (
                  <Choose value={String(when.day)} choices={Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }))} label="Day of the month" onChange={(v) => setWhen({ ...when, day: Number(v) })} />
                )}
              </>
            )}
          </div>
        </Part>

        {!scheduled && (
          <Part name="Only if">
            {draft.if.map((c, i) => (
              <div key={i} className="builder-row">
                <Choose
                  value={c.field}
                  choices={(['status', 'priority', 'owner', 'group', 'tag'] as const).filter((f) => f !== 'group' || groups.length > 0).map((f) => ({ value: f, label: f === 'tag' ? 'it' : `the ${f}` }))}
                  label="Field"
                  onChange={(f) => setCondition(i, { field: f as ConditionField, is: true, value: firstOf(f as ConditionField) })}
                />
                <Choose
                  value={String(c.is)}
                  choices={c.field === 'tag' ? [{ value: 'true', label: 'has the tag' }, { value: 'false', label: 'doesn’t have the tag' }] : [{ value: 'true', label: 'is' }, { value: 'false', label: 'is not' }]}
                  label="Is or is not"
                  onChange={(v) => setCondition(i, { ...c, is: v === 'true' })}
                />
                {value(c.field, c.value, (v) => setCondition(i, { ...c, value: v }), c.field === 'priority' || c.field === 'owner' ? 'empty' : undefined)}
                <Remove onClick={() => patch({ if: draft.if.filter((_, j) => j !== i) })} label="Remove this condition" />
              </div>
            ))}
            <button type="button" className="btn ghost sm" onClick={() => patch({ if: [...draft.if, { field: 'status', is: true, value: firstOf('status') }] })}>
              <Plus size={14} aria-hidden="true" /> Add a condition
            </button>
          </Part>
        )}

        <Part name="Then">
          {draft.then.map((action, i) => (
            <div key={i} className="builder-row">
              <Choose value={action.do} choices={available.map(([v, label]) => ({ value: v, label }))} label="Then" onChange={(kind) => setAction(i, newAction(kind as Action['do']))} />
              {action.do === 'status' && value('status', action.value, (v) => setAction(i, { ...action, value: v ?? '' }))}
              {action.do === 'group' && value('group', action.value, (v) => setAction(i, { ...action, value: v ?? '' }))}
              {(action.do === 'priority' || action.do === 'owner') && value(action.do, action.value, (v) => setAction(i, { ...action, value: v }), action.do === 'owner' ? 'nobody' : 'none')}
              {(action.do === 'add-tag' || action.do === 'remove-tag') && value('tag', action.value, (v) => setAction(i, { ...action, value: v ?? '' }))}
              {action.do === 'due' && (
                <>
                  <span>in</span>
                  <Days value={action.days} min={0} onChange={(days) => setAction(i, { ...action, days })} />
                </>
              )}
              {action.do === 'subtasks' && (
                <textarea
                  className="input"
                  rows={3}
                  aria-label="Subtasks, one per line"
                  placeholder="One subtask per line"
                  value={action.titles.join('\n')}
                  onChange={(e) => setAction(i, { ...action, titles: e.target.value.split('\n') })}
                />
              )}
              {action.do === 'notify' && (
                <>
                  <Choose value={action.to} choices={[...(scheduled ? [] : [{ value: 'owner', label: 'its owner' }]), ...choices.owner]} label="Whom" onChange={(to) => setAction(i, { ...action, to: to ?? 'owner' })} />
                  <input
                    className="input sm grow"
                    value={action.text}
                    maxLength={300}
                    placeholder="Message (optional). {task} is the task’s name"
                    aria-label="Message"
                    onChange={(e) => setAction(i, { ...action, text: e.target.value })}
                  />
                </>
              )}
              {action.do === 'create' && (
                <>
                  <input className="input sm grow" value={action.title} maxLength={200} placeholder="Name of the new task" aria-label="Name of the new task" onChange={(e) => setAction(i, { ...action, title: e.target.value })} />
                  <Choose value={action.groupId} choices={choices.group} nullLabel="first group" label="Group" onChange={(groupId) => setAction(i, { ...action, groupId })} />
                  <Choose value={action.ownerId} choices={choices.owner} nullLabel="no owner" label="Owner" onChange={(ownerId) => setAction(i, { ...action, ownerId })} />
                  <Choose
                    value={action.dueInDays === null ? null : String(action.dueInDays)}
                    choices={[0, 1, 2, 3, 7, 14, 30].map((n) => ({ value: String(n), label: n === 0 ? 'due that day' : `due ${n} day${n === 1 ? '' : 's'} later` }))}
                    nullLabel="no due date"
                    label="Due"
                    onChange={(v) => setAction(i, { ...action, dueInDays: v === null ? null : Number(v) })}
                  />
                </>
              )}
              <Remove onClick={() => patch({ then: draft.then.filter((_, j) => j !== i) })} label="Remove this step" />
            </div>
          ))}
          <button type="button" className="btn ghost sm" onClick={() => patch({ then: [...draft.then, newAction(scheduled ? 'create' : 'status')] })}>
            <Plus size={14} aria-hidden="true" /> {draft.then.length ? 'Also do something else' : 'Choose what to do'}
          </button>
        </Part>

        <p className={`rule-preview${problem ? ' muted' : ''}`} aria-live="polite">
          {problem ?? `${sentence(description)}.`}
        </p>
      </div>
    </Modal>
  );
}

function problemWith({ projectId, when, if: conditions, then }: Draft): string | null {
  if (when.on === 'tag' && !when.value.trim()) return 'Type the tag this is about.';
  if (conditions.some((c) => c.field === 'tag' && !c.value?.trim())) return 'Type the tag of the condition.';
  if (!then.length) return 'Choose what should happen.';
  for (const action of then) {
    if ((action.do === 'add-tag' || action.do === 'remove-tag') && !action.value.trim()) return 'Type the tag to add or remove.';
    if (action.do === 'subtasks' && !action.titles.some((t) => t.trim())) return 'Write at least one subtask.';
    if (action.do === 'create' && !action.title.trim()) return 'Give the new task a name.';
    if (action.do === 'create' && when.on === 'schedule' && !projectId) return 'Choose a project for the new task.';
    if (action.do === 'notify' && !action.to) return 'Choose whom to notify. You add people in Settings.';
    if ((action.do === 'status' || action.do === 'group') && !action.value) return 'Choose a value for each step.';
  }
  return null;
}

function Part({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section className="builder-part" aria-label={name}>
      <h3>{name}</h3>
      <div>{children}</div>
    </section>
  );
}

function Choose({ value, choices, nullLabel, label, onChange }: { value: string | null; choices: Choice[]; nullLabel?: string; label: string; onChange: (value: string | null) => void }) {
  return (
    <select className="select sm" aria-label={label} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      {nullLabel !== undefined && <option value="">{nullLabel}</option>}
      {choices.map((c) => (
        <option key={c.value} value={c.value}>
          {c.label}
        </option>
      ))}
    </select>
  );
}

function Days({ value, min, onChange }: { value: number; min: number; onChange: (days: number) => void }) {
  return (
    <span className="row-gap">
      <input
        type="number"
        className="input sm days-input"
        min={min}
        max={365}
        value={value}
        aria-label="Days"
        onChange={(e) => onChange(Math.min(365, Math.max(min, Math.round(Number(e.target.value)) || min)))}
      />
      days
    </span>
  );
}

function Remove({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button type="button" className="icon-btn sm" onClick={onClick} aria-label={label}>
      <X size={15} />
    </button>
  );
}
