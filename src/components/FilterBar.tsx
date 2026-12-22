import { useMemo, useState, type ReactNode } from 'react';
import { BookmarkPlus, Check, ChevronDown, Search, X } from 'lucide-react';
import { saveView, toast } from '../actions';
import { countFilters, type Due, type Facet, type Filter, isFiltering, matcher, NONE, plain, readFilter, writeFilter } from '../lib/filter';
import { byOrder } from '../lib/logic';
import { useQuery } from '../router';
import { useDb } from '../state';
import type { DB, Task } from '../types';
import { Dot, Popover, useAnchor } from './ui';

interface Option {
  value: string;
  label: string;
  color?: string;
  count: number;
}

/** Lists longer than this get a field to search them. */
const MANY = 9;

const NAMES: Record<Facet, string> = { status: 'Status', priority: 'Priority', owner: 'Owner', tag: 'Tag', project: 'Project' };
const DUE_NAMES: Record<Due, string> = { overdue: 'Overdue', today: 'Due today', week: 'Due in 7 days', none: 'No due date' };

/** The values a facet offers for these tasks, with how many tasks have each. */
function optionsOf(facet: Facet, db: DB, tasks: Task[]): Option[] {
  const { settings } = db;
  const counts = new Map<string, number>();
  const count = (value: string) => counts.set(value, (counts.get(value) ?? 0) + 1);
  for (const t of tasks) {
    if (facet === 'tag') (t.tags.length ? t.tags : [NONE]).forEach(count);
    else count({ status: t.statusId, priority: t.priorityId, owner: t.ownerId, project: t.projectId }[facet] ?? NONE);
  }
  const of = (value: string) => counts.get(value) ?? 0;
  const none = (label: string): Option => ({ value: NONE, label, count: of(NONE) });
  switch (facet) {
    case 'status':
      return settings.statuses.map((s) => ({ value: s.id, label: s.name, color: s.color, count: of(s.id) }));
    case 'priority':
      return [...settings.priorities.map((p) => ({ value: p.id, label: p.name, color: p.color, count: of(p.id) })), none('No priority')];
    case 'owner':
      return [...settings.people.map((p) => ({ value: p.id, label: p.name, color: p.color, count: of(p.id) })), none('No owner')];
    case 'project':
      return db.projects
        .filter((p) => p.status !== 'archived')
        .sort(byOrder)
        .map((p) => ({ value: p.id, label: p.name, color: p.color, count: of(p.id) }));
    case 'tag':
      return [...counts.entries()]
        .filter(([tag]) => tag !== NONE)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([tag, n]): Option => ({ value: tag, label: `#${tag}`, count: n }))
        .concat(none('No tags'));
  }
}

function dueOptions(db: DB, tasks: Task[]): Option[] {
  return Object.entries(DUE_NAMES).map(([value, label]) => {
    const fits = matcher({ ...readFilter(''), due: value as Due }, db.settings);
    return { value, label, count: tasks.filter(fits).length };
  });
}

/**
 * Filters for a list of tasks, kept in the page's address. `tasks` are the ones to choose from
 * and `projectId` is set on a board, so a saved view remembers which project it was about.
 */
export function FilterBar({
  tasks,
  facets,
  projectId,
  extra = '',
  children,
}: {
  tasks: Task[];
  facets: Facet[];
  projectId?: string;
  extra?: string;
  /** More controls for the same row, such as the sort order. */
  children?: ReactNode;
}) {
  const db = useDb();
  const [query, setQuery] = useQuery();
  const filter = useMemo(() => readFilter(query), [query]);
  const set = (patch: Partial<Filter>) => setQuery(writeFilter(query, { ...filter, ...patch }));
  const pick = (facet: Facet, values: string[]) => set({ picked: { ...filter.picked, [facet]: values } });

  return (
    <>
      <label className="toolbar-search">
        <Search size={15} aria-hidden="true" />
        <input type="search" value={filter.text} onChange={(e) => set({ text: e.target.value })} placeholder="Filter tasks" aria-label="Filter tasks" />
      </label>
      <div className="facets" role="group" aria-label="Filters">
        {facets.map((facet) => (
          <FacetButton key={facet} name={NAMES[facet]} options={() => optionsOf(facet, db, tasks)} picked={filter.picked[facet]} onPick={(values) => pick(facet, values)} />
        ))}
        <FacetButton
          name="Due"
          options={() => dueOptions(db, tasks)}
          picked={filter.due ? [filter.due] : []}
          onPick={(values) => set({ due: (values.find((v) => v !== filter.due) as Due) ?? null })}
        />
        {filter.idle && (
          <button type="button" className="btn sm facet on" onClick={() => set({ idle: null })}>
            Untouched for {filter.idle} days <X size={13} aria-label="Remove" />
          </button>
        )}
        {isFiltering(filter) && (
          <button type="button" className="btn ghost sm" onClick={() => setQuery(writeFilter(query, readFilter('')))}>
            Clear
          </button>
        )}
        {countFilters(filter) > 0 && <SaveView query={[query, projectId && `project=${projectId}`, extra].filter(Boolean).join('&')} />}
        {children}
      </div>
    </>
  );
}

function FacetButton({ name, options, picked, onPick }: { name: string; options: () => Option[]; picked: string[]; onPick: (values: string[]) => void }) {
  const pop = useAnchor();
  const all = pop.anchor || picked.length ? options() : [];
  const shown = picked.map((value) => all.find((o) => o.value === value)?.label ?? value);
  return (
    <>
      <button type="button" className={`btn sm facet${picked.length ? ' on' : ''}`} onClick={pop.toggle} aria-expanded={Boolean(pop.anchor)} aria-haspopup="dialog">
        <span className="truncate">{shown.length > 1 ? `${shown[0]} +${shown.length - 1}` : shown[0] ?? name}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      <Popover anchor={pop.anchor} onClose={pop.close} label={`Filter by ${name.toLowerCase()}`} className={`facet-pop ${all.length > MANY ? 'top-sheet' : 'sheet'}`}>
        <OptionList options={all} picked={picked} onPick={onPick} name={name} />
      </Popover>
    </>
  );
}

function OptionList({ options, picked, onPick, name }: { options: Option[]; picked: string[]; onPick: (values: string[]) => void; name: string }) {
  const [text, setText] = useState('');
  const shown = text ? options.filter((o) => plain(o.label).includes(plain(text))) : options;
  const toggle = (value: string) => onPick(picked.includes(value) ? picked.filter((v) => v !== value) : [...picked, value]);
  return (
    <div className="option-list">
      {options.length > MANY && <input className="input sm" autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder={`Find a ${name.toLowerCase()}`} aria-label={`Find a ${name.toLowerCase()}`} />}
      <ul>
        {shown.map((o) => (
          <li key={o.value}>
            <button type="button" role="checkbox" aria-checked={picked.includes(o.value)} className="option" onClick={() => toggle(o.value)}>
              <span className="tick" aria-hidden="true">
                {picked.includes(o.value) && <Check size={12} strokeWidth={3.2} />}
              </span>
              {o.color && <Dot color={o.color} />}
              <span className="grow truncate">{o.label}</span>
              <span className="muted small num">{o.count}</span>
            </button>
          </li>
        ))}
        {!shown.length && <li className="muted small pad">Nothing found</li>}
      </ul>
    </div>
  );
}

function SaveView({ query }: { query: string }) {
  const pop = useAnchor();
  const [name, setName] = useState('');
  return (
    <>
      <button type="button" className="btn ghost sm" onClick={pop.toggle} aria-expanded={Boolean(pop.anchor)}>
        <BookmarkPlus size={14} aria-hidden="true" /> Save view
      </button>
      <Popover anchor={pop.anchor} onClose={pop.close} label="Save this view" className="top-sheet">
        <form
          className="form compact"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            saveView(name.trim(), query);
            setName('');
            pop.close();
            toast('Saved. You find it in the sidebar, under Views.');
          }}
        >
          <label className="field">
            <span>Name of this view</span>
            <input className="input" autoFocus maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Waiting for Ana" />
          </label>
          <button type="submit" className="btn primary" disabled={!name.trim()}>
            Save
          </button>
        </form>
      </Popover>
    </>
  );
}

export function NoMatches({ children }: { children?: ReactNode }) {
  const [query, setQuery] = useQuery();
  return (
    <div className="empty-state">
      <h3>No tasks match</h3>
      <p>{children ?? 'Nothing here fits the filters above.'}</p>
      <button type="button" className="btn sm" onClick={() => setQuery(writeFilter(query, readFilter('')))}>
        Clear filters
      </button>
    </div>
  );
}
