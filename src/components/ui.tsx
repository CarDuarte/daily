import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, X } from 'lucide-react';
import { colorName, fillOf, IDENTITY_COLORS, inkOf, toneOf } from '../lib/colors';
import { formatRelative } from '../lib/dates';
import { clampProgress } from '../lib/logic';
import type { Label } from '../types';

// ---------- Escape closes only the most recently opened layer

const escapeStack: { current: () => void; isTask: boolean }[] = [];

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !escapeStack.length) return;
  e.preventDefault();
  escapeStack[escapeStack.length - 1].current();
});

export function useEscape(handler: () => void, active = true, isTask = false) {
  const ref = useRef(handler);
  useLayoutEffect(() => {
    ref.current = handler;
  });
  useEffect(() => {
    if (!active) return;
    const entry = { current: () => ref.current(), isTask };
    escapeStack.push(entry);
    return () => {
      const i = escapeStack.indexOf(entry);
      if (i >= 0) escapeStack.splice(i, 1);
    };
  }, [active, isTask]);
}

/**
 * For just before an open task closes because someone goes back. Many fields save when you leave them,
 * so the one you are typing in is left first. A dialog or a list that was opened over the task goes with it.
 */
export function leaveTask() {
  (document.activeElement as HTMLElement | null)?.blur();
  const task = escapeStack.findIndex((layer) => layer.isTask);
  if (task >= 0) for (const layer of escapeStack.slice(task + 1).reverse()) layer.current();
}

// ---------- The keyboard in a layer: a task, a dialog, a menu or another small window

const CONTROLS = ':is(a[href], button, input, select, textarea, [tabindex]):not(:disabled, [tabindex="-1"])';
const controlsIn = (layer: Element) => [...layer.querySelectorAll<HTMLElement>(CONTROLS)].filter((c) => c.getClientRects().length > 0);

/** What had the focus when each layer opened. */
const openers = new WeakMap<Element, Element | null>();

/** Gives the focus back to what opened a layer, or to the page when that is gone. */
function giveBack(layer: Element) {
  let to = openers.get(layer) ?? null;
  // It can be gone because it was in a layer itself, like an item of a menu. Then it is what opened that one.
  while (to && !to.isConnected) {
    let around: Element | null = to;
    while (around && !openers.has(around)) around = around.parentElement;
    to = around && (openers.get(around) ?? null);
  }
  const target = to ?? document.getElementById('main');
  if (target instanceof HTMLElement) target.focus({ preventScroll: true });
}

/**
 * Stands before or after a layer and sends Tab round to its other end. Watching the last control
 * instead would skip parts of a date field, which has several to tab through.
 */
function guard(layer: HTMLElement, place: 'before' | 'after'): HTMLElement {
  const el = document.createElement('span');
  el.className = 'focus-guard';
  el.tabIndex = 0;
  el.setAttribute('aria-hidden', 'true');
  el.addEventListener('focus', () => (controlsIn(layer).at(place === 'before' ? -1 : 0) ?? layer).focus());
  layer[place](el);
  return el;
}

/**
 * Moves the focus into a layer when it opens, keeps Tab inside, and gives the focus back when it
 * closes. Without a `first`, the layer itself gets it, so a screen reader reads out its name. A field
 * inside that takes the focus by itself keeps it.
 */
export function useLayer(ref: RefObject<HTMLElement | null>, { open = true, opener, first }: { open?: boolean; opener?: HTMLElement | null; first?: (layer: HTMLElement) => HTMLElement | null | undefined } = {}) {
  const [before] = useState(() => document.activeElement);
  /** In development React closes and opens everything once more right away. Then the focus belongs where it was. */
  const inside = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const layer = ref.current;
    if (!open || !layer) return;
    openers.set(layer, opener ?? before);
    const again = layer.contains(inside.current) ? inside.current : null;
    if (!layer.contains(document.activeElement)) (again ?? first?.(layer) ?? layer).focus({ preventScroll: true });
    const guards = [guard(layer, 'before'), guard(layer, 'after')];
    return () => {
      for (const el of guards) el.remove();
      // Unless someone has clicked elsewhere by now.
      const at = document.activeElement as HTMLElement | null;
      inside.current = at;
      if (!at || at === document.body || layer.contains(at)) giveBack(layer);
    };
  }, [open, opener]);
}

export function useLatest<T>(value: T) {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

export function useLocalState<T>(key: string, initial: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (next: T) => {
      setValue(next);
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // Storage can be unavailable (private mode); the value still applies for this visit.
      }
    },
    [key],
  );
  return [value, set];
}

/** Re-renders every `intervalMs` while mounted; returns the current time. */
export function useNow(intervalMs: number, active = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs, active]);
  return now;
}

// ---------- Popover & menu

export function useAnchor() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const toggle = useCallback((e: ReactMouseEvent<HTMLElement>) => {
    const el = e.currentTarget;
    setAnchor((current) => (current ? null : el));
  }, []);
  const close = useCallback(() => setAnchor(null), []);
  return { anchor, toggle, close, setAnchor };
}

interface PopoverProps {
  anchor: HTMLElement | null;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  align?: 'start' | 'end';
  label?: string;
  /** For one to read first: the focus doesn't start on its first button. */
  toRead?: boolean;
}

const firstChoice = (layer: HTMLElement) => layer.querySelector<HTMLElement>('[aria-selected="true"]') ?? controlsIn(layer)[0];

/** The arrow keys move between the choices in a small window, and Home and End to the first and the last. */
function moveByKey(e: KeyboardEvent) {
  const at = e.target as HTMLElement;
  // In a field the keys belong to the field. But from a search, down leads to what it found.
  const inField = at.matches('select, textarea, input:not([type="checkbox"], [type="radio"])');
  if (inField && !(e.key === 'ArrowDown' && at.matches('input:is([type="search"], [type="text"], :not([type])):not([list])'))) return;
  const controls = controlsIn(e.currentTarget as Element);
  const i = controls.indexOf(at);
  const next = { ArrowDown: i + 1, ArrowUp: i < 0 ? -1 : i - 1, Home: 0, End: -1 }[e.key];
  if (next === undefined || !controls.length) return;
  e.preventDefault();
  controls.at(next % controls.length)!.focus();
}

export function Popover({ anchor, onClose, children, className = '', align = 'start', label, toRead = false }: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const onCloseRef = useLatest(onClose);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  useEscape(onClose, Boolean(anchor));
  useLayer(ref, { open: Boolean(anchor), opener: anchor, first: toRead ? undefined : firstChoice });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!anchor || !el) return;
    const place = () => {
      const a = anchor.getBoundingClientRect();
      const p = el.getBoundingClientRect();
      const margin = 8;
      let left = align === 'end' ? a.right - p.width : a.left;
      left = Math.min(Math.max(margin, left), window.innerWidth - p.width - margin);
      let top = a.bottom + 4;
      if (top + p.height > window.innerHeight - margin && a.top - p.height - 4 > margin) top = a.top - p.height - 4;
      setPos({ top: Math.max(margin, top), left });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    return () => observer.disconnect();
  }, [anchor, align]);

  useEffect(() => {
    if (!anchor) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (ref.current?.contains(target) || anchor.contains(target)) return;
      onCloseRef.current();
    };
    const onScroll = (e: Event) => {
      if (ref.current?.contains(e.target as Node)) return;
      onCloseRef.current();
    };
    const onResize = () => onCloseRef.current();
    const el = ref.current;
    el?.addEventListener('keydown', moveByKey);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      el?.removeEventListener('keydown', moveByKey);
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [anchor, onCloseRef]);

  if (!anchor) return null;
  return createPortal(
    <div
      ref={ref}
      className={`popover ${className}`}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      // Measured before it's placed; opacity (unlike visibility) lets autoFocus work meanwhile.
      style={{ top: pos?.top ?? 0, left: pos?.left ?? 0, opacity: pos ? 1 : 0 }}
    >
      {children}
    </div>,
    document.body,
  );
}

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}

export function Menu({
  anchor,
  onClose,
  items,
  align = 'end',
}: {
  anchor: HTMLElement | null;
  onClose: () => void;
  items: (MenuItem | 'separator')[];
  align?: 'start' | 'end';
}) {
  return (
    <Popover anchor={anchor} onClose={onClose} className="menu" align={align}>
      <div role="menu">
        {items.map((item, i) =>
          item === 'separator' ? (
            <div key={i} className="menu-sep" role="separator" />
          ) : (
            <button
              key={i}
              type="button"
              role="menuitem"
              className={`menu-item${item.danger ? ' danger' : ''}`}
              disabled={item.disabled}
              onClick={() => {
                onClose();
                item.onSelect();
              }}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ),
        )}
      </div>
    </Popover>
  );
}

// ---------- Modal

export function Modal({
  title,
  onClose,
  children,
  footer,
  width = 520,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
}) {
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  useEscape(onClose);
  useLayer(ref);
  return createPortal(
    <div
      className="overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={ref} className="modal" role="dialog" aria-modal="true" aria-labelledby={titleId} style={{ maxWidth: width }} tabIndex={-1}>
        <header className="modal-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

// ---------- Inline editing

export function InlineText({
  value,
  onSave,
  placeholder = '',
  className = '',
  allowEmpty = false,
  multiline = false,
  label,
}: {
  value: string;
  onSave: (value: string) => void;
  placeholder?: string;
  className?: string;
  allowEmpty?: boolean;
  multiline?: boolean;
  label: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const finished = useRef(false);
  /** The text when you began: leaving the field without typing must not undo what someone else changed meanwhile. */
  const before = useRef(value);

  const start = () => {
    finished.current = false;
    before.current = value;
    setDraft(value);
    setEditing(true);
  };
  const finish = (save: boolean) => {
    if (finished.current) return;
    finished.current = true;
    setEditing(false);
    const next = draft.trim();
    if (save && next !== before.current.trim() && (allowEmpty || next)) onSave(next);
  };

  if (!editing) {
    return (
      <span
        className={`inline-text ${className}${value ? '' : ' empty'}`}
        role="button"
        tabIndex={0}
        aria-label={`Edit ${label}: ${value || 'empty'}`}
        onClick={start}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            start();
          }
        }}
      >
        {value || placeholder}
      </span>
    );
  }

  const common = {
    className: `inline-input ${className}`,
    value: draft,
    autoFocus: true,
    'aria-label': label,
    placeholder,
    onBlur: () => finish(true),
    onFocus: (e: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) => e.currentTarget.select(),
    onKeyDown: (e: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        finish(false);
      } else if (e.key === 'Enter' && !(multiline && e.shiftKey)) {
        e.preventDefault();
        finish(true);
      }
    },
  };
  return multiline ? (
    <textarea rows={2} {...common} onChange={(e) => setDraft(e.target.value)} />
  ) : (
    <input {...common} onChange={(e) => setDraft(e.target.value)} />
  );
}

/** A textarea that saves itself shortly after typing stops and when it loses focus. */
export function AutoSaveText({
  value,
  onSave,
  placeholder,
  label,
  rows = 4,
}: {
  value: string;
  onSave: (value: string) => void;
  placeholder?: string;
  label: string;
  rows?: number;
}) {
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  const pending = useRef<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const saveRef = useLatest(onSave);
  const ref = useRef<HTMLTextAreaElement>(null);

  // An edit from elsewhere shows up here too, unless you are in the middle of typing.
  useEffect(() => {
    if (pending.current === null) setDraft((current) => (focused.current && current.trim() === value.trim() ? current : value));
  }, [value]);

  // Grows with the text, so long notes can be read without scrolling inside a small box.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [draft]);

  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    if (pending.current !== null) {
      saveRef.current(pending.current);
      pending.current = null;
    }
  }, [saveRef]);

  useEffect(() => flush, [flush]);

  return (
    <textarea
      ref={ref}
      className="autosave"
      rows={rows}
      value={draft}
      placeholder={placeholder}
      aria-label={label}
      onFocus={() => {
        focused.current = true;
      }}
      onBlur={() => {
        focused.current = false;
        flush();
      }}
      onChange={(e) => {
        setDraft(e.target.value);
        pending.current = e.target.value;
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(flush, 700);
      }}
    />
  );
}

// ---------- Progress

export function ProgressBar({ value, label = 'Progress', size = 'md' }: { value: number; label?: string; size?: 'sm' | 'md' }) {
  const v = clampProgress(value);
  return (
    <div
      className={`meter meter-${size}${v >= 100 ? ' complete' : ''}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={v}
    >
      <div className="meter-fill" style={{ width: `${v}%` }} />
    </div>
  );
}

/** Drag or use arrow keys; the value is saved when released. */
export function ProgressSlider({ value, onCommit, label = 'Progress' }: { value: number; onCommit: (value: number) => void; label?: string }) {
  const [local, setLocal] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  const commitRef = useLatest(onCommit);
  const valueRef = useLatest(value);

  useEffect(() => setLocal(value), [value]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // The native change event fires once, on release, unlike React's onChange.
    const onChange = () => {
      const next = Number(el.value);
      if (next !== valueRef.current) commitRef.current(next);
    };
    el.addEventListener('change', onChange);
    return () => el.removeEventListener('change', onChange);
  }, [commitRef, valueRef]);

  return (
    <div className={`slider${local >= 100 ? ' complete' : local <= 0 ? ' zero' : ''}`}>
      <input
        ref={ref}
        type="range"
        min={0}
        max={100}
        step={5}
        value={local}
        aria-label={label}
        aria-valuetext={`${local}%`}
        onChange={(e) => setLocal(Number(e.target.value))}
        style={{ '--p': `${local}%` } as CSSProperties}
      />
      <span className="slider-value">{local}%</span>
    </div>
  );
}

// ---------- Labels (statuses, priorities)

export function Pill({ color, children, className = '' }: { color: string; children: ReactNode; className?: string }) {
  return (
    <span className={`pill ${className}`} style={toneOf(color)}>
      {children}
    </span>
  );
}

/** The colored mark in front of a label. For statuses its shape tells the kind: open, moving or done. */
export function ToneDot({ kind }: { kind?: Label['kind'] }) {
  return <span className={`tone-dot${kind ? ` ${kind}` : ''}`} aria-hidden="true" />;
}

/** Signal bars for a priority: more bars means more urgent, so the order doesn't depend on color. */
export function LevelBars({ rank, total }: { rank: number; total: number }) {
  const filled = total < 2 ? 4 : Math.round(4 - (rank / (total - 1)) * 3);
  return (
    <svg className="level" width={15} height={12} viewBox="0 0 15 12" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <rect key={i} x={i * 4} y={9 - i * 3} width={3} height={3 + i * 3} rx={0.75} className={i < filled ? 'on' : undefined} />
      ))}
    </svg>
  );
}

/** A person's initial on their color. Always shown next to the name, so it's hidden from screen readers. */
export function Avatar({ name, color }: { name: string; color: string }) {
  return (
    <span className="avatar" style={toneOf(color)} aria-hidden="true">
      {[...name.trim()][0]?.toUpperCase() ?? '?'}
    </span>
  );
}

export function LabelPicker({
  anchor,
  onClose,
  labels,
  value,
  onPick,
  noneLabel,
}: {
  anchor: HTMLElement | null;
  onClose: () => void;
  labels: Label[];
  value: string | null;
  onPick: (id: string | null) => void;
  noneLabel?: string;
}) {
  return (
    <Popover anchor={anchor} onClose={onClose} className="label-picker" label="Choose a label">
      <div className="label-options" role="listbox">
        {labels.map((l) => (
          <button
            key={l.id}
            type="button"
            role="option"
            aria-selected={l.id === value}
            className="label-option"
            style={toneOf(l.color)}
            onClick={() => {
              onClose();
              onPick(l.id);
            }}
          >
            <ToneDot kind={l.kind} />
            <span className="grow truncate">{l.name}</span>
            {l.id === value && <Check size={16} strokeWidth={2.6} aria-hidden="true" />}
          </button>
        ))}
        {noneLabel && (
          <button
            type="button"
            role="option"
            aria-selected={value === null}
            className="label-option none"
            onClick={() => {
              onClose();
              onPick(null);
            }}
          >
            {noneLabel}
          </button>
        )}
      </div>
      <a className="label-edit" href="#/settings" onClick={onClose}>
        Edit labels
      </a>
    </Popover>
  );
}

// ---------- Dates

export function DateButton({
  value,
  onChange,
  placeholder = 'Set date',
  tone,
  label,
  clearable = true,
}: {
  value: string | null;
  onChange: (value: string | null) => void;
  placeholder?: string;
  tone?: 'overdue' | 'today' | null;
  label: string;
  clearable?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const open = () => {
    const el = ref.current;
    if (!el) return;
    try {
      el.showPicker();
    } catch {
      el.focus();
    }
  };
  return (
    <span className={`date-btn${value ? '' : ' empty'}${tone ? ` tone-${tone}` : ''}`}>
      <button type="button" className="date-btn-label" onClick={open} aria-label={`${label}: ${value ? formatRelative(value) : 'not set'}`}>
        {value ? formatRelative(value) : placeholder}
      </button>
      <input
        ref={ref}
        type="date"
        className="date-native"
        tabIndex={-1}
        aria-hidden="true"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value || null)}
      />
      {clearable && value && (
        <button type="button" className="date-clear" aria-label={`Clear ${label[0].toLowerCase()}${label.slice(1)}`} onClick={() => onChange(null)}>
          <X size={12} />
        </button>
      )}
    </span>
  );
}

// ---------- Small controls

export function CheckCircle({
  checked,
  onChange,
  label,
  size = 'md',
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  size?: 'sm' | 'md';
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      className={`check-circle ${size}${checked ? ' checked' : ''}`}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
    >
      <Check size={size === 'sm' ? 10 : 12} strokeWidth={3.2} />
    </button>
  );
}

export function ColorSwatches({
  value,
  onChange,
  colors = IDENTITY_COLORS,
  label = 'Color',
}: {
  value: string;
  onChange: (color: string) => void;
  colors?: readonly string[];
  label?: string;
}) {
  return (
    <div className="swatches" role="radiogroup" aria-label={label}>
      {colors.map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={c === value}
          aria-label={colorName(c)}
          title={colorName(c)}
          className={`swatch${c === value ? ' selected' : ''}`}
          style={{ background: fillOf(c), color: inkOf(c) }}
          onClick={() => onChange(c)}
        >
          {c === value && <Check size={13} strokeWidth={3} />}
        </button>
      ))}
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string; icon?: ReactNode }[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          className={o.value === value ? 'active' : ''}
          onClick={() => onChange(o.value)}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Dot({ color, size = 10 }: { color: string; size?: number }) {
  return <span className="dot" aria-hidden="true" style={{ background: fillOf(color), width: size, height: size }} />;
}

/** The Daily mark: a check drawn as a line on a transit map, with the current stop at its end. */
export function BrandMark({ size = 30 }: { size?: number }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="9" fill="#0c6e80" />
      <path d="M7.5 16.5 13.5 22.5 23.5 12.5" fill="none" stroke="#ffffff" strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="23.5" cy="11" r="4.6" fill="#f6c545" stroke="#0c6e80" strokeWidth="2.2" />
    </svg>
  );
}

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-state">
      {icon && <div className="empty-icon">{icon}</div>}
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}
