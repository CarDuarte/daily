import { useMemo } from 'react';
import { ChevronLeft, ChevronRight, ClipboardCopy, Download, Printer } from 'lucide-react';
import { exportCsv, openTask, toast } from '../actions';
import { EmptyState, Segmented } from '../components/ui';
import { todayKey } from '../lib/dates';
import { setParam } from '../lib/filter';
import { byOrder } from '../lib/logic';
import { buildReport, type Period, rangeOf, type ReportBy, type ReportSection, toHtml, toMarkdown } from '../lib/report';
import { useQuery } from '../router';
import { accountsAtom, useAtom, useDb } from '../state';

const MAX_BACK = 260;

export function ReportPage() {
  const db = useDb();
  const accounts = useAtom(accountsAtom);
  const [query, setQuery] = useQuery();
  const params = new URLSearchParams(query);
  const today = todayKey();
  const period: Period = params.get('period') === 'month' ? 'month' : 'week';
  const by: ReportBy = params.get('by') === 'owner' ? 'owner' : 'project';
  const back = Math.min(MAX_BACK, Math.max(0, Math.floor(Number(params.get('back'))) || 0));
  const ownerId = params.get('owner');
  const projectId = params.get('project');
  const notes = params.has('notes');
  const set = (name: string, value: string | null) => setQuery(setParam(query, name, value));

  const range = rangeOf(period, back, today, db.settings.weekStartsOn);
  const report = useMemo(
    () => buildReport(db, { range, by, today, ownerId, projectId, notes, accounts }),
    [db, range.from, range.to, by, today, ownerId, projectId, notes, accounts],
  );
  const name = period === 'week' ? ['This week', 'Last week'][back] ?? `${back} weeks ago` : ['This month', 'Last month'][back] ?? range.title;

  const copy = async () => {
    try {
      // Both forms, so it pastes with headings into an email and as plain text into a chat.
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([toHtml(report)], { type: 'text/html' }),
          'text/plain': new Blob([toMarkdown(report)], { type: 'text/plain' }),
        }),
      ]);
      toast('Copied. Paste it into an email, a document or a chat.');
    } catch {
      toast('Your browser didn’t allow copying.', 'error');
    }
  };
  const exportTime = () => {
    const projects = new Map(db.projects.map((p) => [p.id, p.name]));
    const entries = db.activities.filter((a) => a.date >= range.from && a.date <= range.to).sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`));
    exportCsv(`daily-time-${range.from}-to-${range.to}.csv`, [
      ['Date', 'Start', 'Minutes', 'Hours', 'What', 'Project', 'Notes'],
      ...entries.map((a) => [a.date, a.startTime, a.minutes, Math.round((a.minutes / 60) * 100) / 100, a.title, projects.get(a.projectId ?? '') ?? '', a.notes]),
    ]);
  };
  const empty = report.sections.every((s) => !s.count);

  return (
    <div className="page report-page">
      <header className="page-head">
        <div className="day-nav">
          <button type="button" className="icon-btn no-print" aria-label={`Previous ${period}`} disabled={back >= MAX_BACK} onClick={() => set('back', String(back + 1))}>
            <ChevronLeft size={20} />
          </button>
          <div>
            <h1>{name}</h1>
            <p className="page-sub">{name === range.title ? 'Report' : range.title}</p>
          </div>
          <button type="button" className="icon-btn no-print" aria-label={`Next ${period}`} disabled={back === 0} onClick={() => set('back', back > 1 ? String(back - 1) : null)}>
            <ChevronRight size={20} />
          </button>
        </div>
        <div className="page-actions no-print">
          {report.sections.some((s) => s.key === 'time') && (
            <button type="button" className="btn ghost" onClick={exportTime}>
              <Download size={15} aria-hidden="true" /> Time as CSV
            </button>
          )}
          <button type="button" className="btn" onClick={() => window.print()}>
            <Printer size={15} aria-hidden="true" /> Print
          </button>
          <button type="button" className="btn primary" disabled={empty} onClick={() => void copy()}>
            <ClipboardCopy size={15} aria-hidden="true" /> Copy report
          </button>
        </div>
      </header>

      <div className="toolbar no-print">
        <Segmented
          value={period}
          label="Period"
          onChange={(v) => setQuery(setParam(setParam(query, 'back', null), 'period', v === 'month' ? v : null))}
          options={[
            { value: 'week', label: 'Week' },
            { value: 'month', label: 'Month' },
          ]}
        />
        <Segmented
          value={by}
          label="Group by"
          onChange={(v) => set('by', v === 'owner' ? v : null)}
          options={[
            { value: 'project', label: 'By project' },
            { value: 'owner', label: 'By person' },
          ]}
        />
        <select className="select sm" value={projectId ?? ''} onChange={(e) => set('project', e.target.value || null)} aria-label="Project">
          <option value="">All projects</option>
          {[...db.projects].sort(byOrder).map((p) => (
            <option key={p.id} value={p.id}>
              {p.icon} {p.name}
            </option>
          ))}
        </select>
        {db.settings.people.length > 0 && (
          <select className="select sm" value={ownerId ?? ''} onChange={(e) => set('owner', e.target.value || null)} aria-label="Person">
            <option value="">Everyone</option>
            {db.settings.people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        <label className="toggle">
          <input type="checkbox" checked={notes} onChange={(e) => set('notes', e.target.checked ? '1' : null)} />
          Include my daily notes
        </label>
      </div>

      {empty ? (
        <EmptyState title="Nothing to report">No tasks were finished or got an update in this period, and nothing is in progress or due.</EmptyState>
      ) : (
        <div className="card report">
          {report.sections.filter((s) => s.count).map((s) => (
            <Section key={s.key} section={s} />
          ))}
        </div>
      )}
    </div>
  );
}

function Section({ section }: { section: ReportSection }) {
  const isTask = section.key !== 'time' && section.key !== 'notes';
  return (
    <section>
      <h2>
        {section.title} {isTask && <span className="count">{section.count}</span>}
      </h2>
      {section.groups.map((g) => (
        <div key={g.name} className="report-group">
          {g.name && <h3>{g.name}</h3>}
          <ul>
            {g.items.map((item) => (
              <li key={item.id}>
                {isTask ? (
                  <button type="button" className="report-item" onClick={() => openTask(item.id)}>
                    {item.title}
                  </button>
                ) : (
                  <span className="report-text">{item.title}</span>
                )}
                {item.detail && <span className="muted small"> {item.detail}</span>}
                {item.updates && (
                  <ul className="report-updates">
                    {item.updates.map((u) => (
                      <li key={u.id}>
                        <span className="muted small">{u.detail}:</span> <span className="report-text">{u.text}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
