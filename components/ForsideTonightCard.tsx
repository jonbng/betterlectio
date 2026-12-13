import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { BookOpen, CalendarPlus, Check, ChevronDown, Moon, Plus, Upload, X } from 'lucide-react';
import { useTranslation, formatWeekday, formatLocaleTime, type TFunction } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { getHoldDisplayName, getHoldHue } from '@/lib/hold-mapping';
import { getLoggedInUserId } from '@/lib/profile-cache';
import { toLocalISODate } from '@/lib/local-date';
import { getCachedOpgaver } from '@/lib/opgaver-deadlines-cache';
import { useSyncedHomeworkDone, type HomeworkDoneItem } from '@/lib/use-homework-done';
import {
  calendarDaysBetween,
  describeTargetDay,
  findNextSchoolDay,
  isEveningMode,
  parseLocalISODate,
} from '@/lib/tonight/dates';
import {
  addTodo,
  deadlinesForTonight,
  extractAbsId,
  homeworkForDay,
  pruneTodos,
  removeTodo,
  splitHoldPrefix,
  todosForTarget,
  toggleTodo,
  type Todo,
  type TonightDeadline,
  type TonightHomework,
} from '@/lib/tonight/model';
import {
  buildDayKnowledge,
  lessonCountsFromSnapshot,
  readRecordedSchoolDays,
  SCHOOL_DAYS_EVENT,
} from '@/lib/tonight/school-days';
import { readLektierSnapshot } from '@/lib/tonight/lektier-snapshot';
import { newLocalId, readNotifySnapshot, useTodos } from '@/lib/tonight/storage';
import type { LektieEntry } from '@/components/ForsideDashboard';
import type { ForsideOpgave } from '@/components/ForsideOpgaverCard';

// ── Adapters (data already on the page / in local caches) ────────────

const DEFAULT_FORSIDE_HOMEWORK_LIMIT = 5;

/** Lectio's island says "Her vises de næste 5 lektier"; schools can change N. */
function readForsideHomeworkLimit(): number {
  const title = document.getElementById('s_m_Content_Content_LektierDashBoardBlock')?.getAttribute('title') || '';
  const n = Number(title.match(/(\d+)/)?.[1]);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_FORSIDE_HOMEWORK_LIMIT;
}

/** Homework lines from the forside row tooltip ("item\n    (note)\nitem2"). */
function itemsFromFullText(fullText: string): string[] {
  const homeworkPart = fullText.split(/\n\s*\n\s*Øvrigt indhold:/)[0];
  return homeworkPart
    .split('\n')
    .filter((line) => line.trim() && !/^\s/.test(line))
    .map((line) => line.replace(/^-\s*/, '').trim());
}

function fromForside(entry: LektieEntry): TonightHomework | null {
  if (!entry.dateRaw) return null;
  const entryId = extractAbsId(entry.activityUrl);
  const { hold, text } = splitHoldPrefix(entry.holdCode, entry.description);
  const fullText = entry.fullDescription.split(/\n\s*\n\s*Øvrigt indhold:/)[0].trim();
  return {
    key: entryId || entry.activityUrl || `${entry.date}-${hold}`,
    entryId,
    hold,
    text: text || fullText,
    fullText,
    activityUrl: entry.activityUrl,
    lessonAt: entry.dateRaw,
    dateText: entry.date,
    title: null,
    items: itemsFromFullText(entry.fullDescription),
    note: null,
    teacher: null,
    room: null,
  };
}

function fromSnapshot(schoolId: string, studentId: string | null): TonightHomework[] {
  return readLektierSnapshot(schoolId, studentId).map((entry) => {
    const text = entry.items[0] || entry.title || '';
    return {
      key: entry.entryId || entry.activityUrl || `${entry.dateText}-${entry.hold}`,
      entryId: entry.entryId,
      hold: entry.hold,
      text,
      fullText: entry.items.join('\n') || text,
      activityUrl: entry.activityUrl,
      lessonAt: new Date(entry.date),
      dateText: entry.dateText,
      title: entry.title,
      items: entry.items,
      note: entry.note,
      teacher: entry.teacherName || null,
      room: entry.room || null,
    };
  });
}

function toDoneItem(item: TonightHomework): HomeworkDoneItem {
  return {
    key: item.key,
    entryId: item.entryId,
    rpcEntry: () => ({
      displayDate: item.dateText || toLocalISODate(item.lessonAt),
      hold: item.hold,
      lessonDate: toLocalISODate(item.lessonAt),
      note: item.note,
      room: item.room,
      teacher: item.teacher,
      title: item.title,
      itemsJson: item.items.map((text, index) => ({
        id: `${item.entryId || item.key}_${index}`,
        text,
        file_url: null,
        activity_url: null,
        note: null,
      })),
    }),
  };
}

// ── Formatting ────────────────────────────────────────────────────────

function targetLabels(now: Date, target: Date, t: TFunction) {
  const label = describeTargetDay(now, target);
  const day = label.kind === 'date'
    ? `${formatWeekday(target)} ${target.getDate()}/${target.getMonth() + 1}`
    : formatWeekday(target);
  if (label.kind === 'today') {
    return { heading: t('forside.tonight.targetToday'), inline: t('forside.tonight.targetTodayInline') };
  }
  if (label.kind === 'tomorrow') {
    return { heading: t('forside.tonight.targetTomorrow'), inline: t('forside.tonight.targetTomorrowInline') };
  }
  return { heading: t('forside.tonight.targetDay', { day }), inline: t('forside.tonight.targetDayInline', { day }) };
}

function formatDue(deadline: Date, now: Date, t: TFunction): string {
  const time = formatLocaleTime(deadline, { hour: '2-digit', minute: '2-digit' });
  const days = calendarDaysBetween(now, deadline);
  const diffMs = deadline.getTime() - now.getTime();
  if (days <= 0) {
    const mins = Math.max(1, Math.floor(diffMs / 60_000));
    return mins < 60
      ? t('forside.tonight.dueInMinutes', { n: mins })
      : t('forside.tonight.dueInHours', { n: Math.floor(mins / 60) });
  }
  if (days === 1) return t('forside.tonight.dueTomorrowAt', { time });
  return t('forside.tonight.dueDayAt', { day: formatWeekday(deadline), time });
}

function todoDateLabel(date: string, now: Date, t: TFunction): { text: string; overdue: boolean } {
  const parsed = parseLocalISODate(date);
  if (!parsed) return { text: date, overdue: false };
  const days = calendarDaysBetween(now, parsed);
  if (days < 0) return { text: t('forside.tonight.overdue'), overdue: true };
  if (days === 0) return { text: t('dates.todayCapitalized'), overdue: false };
  if (days === 1) {
    const tomorrow = t('dates.tomorrow');
    return { text: tomorrow.charAt(0).toUpperCase() + tomorrow.slice(1), overdue: false };
  }
  return { text: `${formatWeekday(parsed, 'short')} ${parsed.getDate()}/${parsed.getMonth() + 1}`, overdue: false };
}

function openActivity(href: string) {
  const activityUrl = href.startsWith('/') ? `${window.location.origin}${href}` : href;
  window.dispatchEvent(new CustomEvent('betterlectio:openActivityModal', { detail: { url: activityUrl } }));
}

function openAssignment(deadline: TonightDeadline) {
  window.dispatchEvent(new CustomEvent('betterlectio:openOpgaveDetail', {
    detail: {
      entry: {
        title: deadline.title,
        url: deadline.url,
        hold: deadline.hold,
        deadline: deadline.deadline,
        deadlineText: deadline.deadlineText,
        studentTime: '',
        status: 'venter' as const,
        absence: '',
        awaiting: '',
        note: '',
        grade: '',
        gradeExtra: '',
      },
    },
  }));
}

// ── Small pieces ──────────────────────────────────────────────────────

function TickButton({ done, onToggle, label, tourTarget }: { done: boolean; onToggle: () => void; label: string; tourTarget?: string }) {
  return (
    <button
      type="button"
      data-tour={tourTarget}
      role="checkbox"
      aria-checked={done}
      aria-label={label}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); onToggle(); }}
      className={cn(
        'relative mt-px inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-[background-color,border-color,transform] duration-150 active:scale-[0.88]',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-card',
        // Bigger hit area without changing layout.
        "before:absolute before:-inset-2 before:content-['']",
        done
          ? 'border-[oklch(0.58_0.15_145)] bg-[oklch(0.58_0.15_145)] text-white dark:border-[oklch(0.62_0.13_145)] dark:bg-[oklch(0.62_0.13_145)] dark:text-[oklch(0.16_0.01_145)]'
          : 'border-[oklch(0.75_0.01_265)] bg-card hover:border-primary dark:border-[oklch(0.42_0.006_285)] dark:hover:border-primary',
      )}
    >
      {done && <Check size={12} strokeWidth={3} className="animate-[bl-success-pop_260ms_cubic-bezier(0.34,1.56,0.64,1)_both]" />}
    </button>
  );
}

function HoldPill({ hold }: { hold: string }) {
  if (!hold) return null;
  return (
    <span
      className="hold-pill-dynamic inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-semibold leading-[1.5] whitespace-nowrap"
      style={{ '--hold-hue': getHoldHue(hold) } as any}
    >
      {getHoldDisplayName(hold)}
    </span>
  );
}

const ROW = 'group/tonight flex items-start gap-3 border-t border-border/60 px-4 py-2.5';

// ── Card ──────────────────────────────────────────────────────────────

interface Props {
  lektier: LektieEntry[];
  opgaver: ForsideOpgave[];
  schoolId: string;
}

export function ForsideTonightCard({ lektier, opgaver, schoolId }: Props) {
  const { t } = useTranslation();
  const studentId = useMemo(() => getLoggedInUserId(), []);
  const forsideLimit = useMemo(() => readForsideHomeworkLimit(), []);

  // Re-evaluate the clock every minute so 15:00 / midnight flips happen live.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  // Schedule knowledge: recorded own-schedule views + notification snapshot.
  const [knowledgeTick, setKnowledgeTick] = useState(0);
  const [snapshotCounts, setSnapshotCounts] = useState<Map<string, number>>(() => new Map());
  useEffect(() => {
    const onDays = () => setKnowledgeTick((n) => n + 1);
    window.addEventListener(SCHOOL_DAYS_EVENT, onDays);
    let cancelled = false;
    void readNotifySnapshot().then((snapshot) => {
      if (cancelled) return;
      setSnapshotCounts(lessonCountsFromSnapshot(snapshot as any, `${schoolId}:${studentId}`));
    });
    return () => {
      cancelled = true;
      window.removeEventListener(SCHOOL_DAYS_EVENT, onDays);
    };
  }, [schoolId, studentId]);

  const forsideHomework = useMemo(
    () => lektier.map(fromForside).filter((h): h is TonightHomework => h !== null),
    [lektier],
  );
  const snapshotHomework = useMemo(() => fromSnapshot(schoolId, studentId), [schoolId, studentId]);

  const dayKey = toLocalISODate(now);
  const hourBucket = now.getHours() < 5 ? 'night' : 'day';
  const target = useMemo(() => {
    const knowledge = buildDayKnowledge({
      recorded: readRecordedSchoolDays(schoolId, studentId, now),
      snapshot: snapshotCounts,
      homeworkDates: [...forsideHomework, ...snapshotHomework].map((h) => toLocalISODate(h.lessonAt)),
    });
    return findNextSchoolDay(now, knowledge);
    // Recompute when the day/rollover changes or new knowledge arrives, not every minute.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dayKey, hourBucket, knowledgeTick, snapshotCounts, forsideHomework, snapshotHomework, schoolId, studentId]);

  const homework = useMemo(
    () => homeworkForDay(forsideHomework, snapshotHomework, target, forsideLimit),
    [forsideHomework, snapshotHomework, target, forsideLimit],
  );

  const deadlines = useMemo(() => {
    const cached = getCachedOpgaver(schoolId) ?? [];
    return deadlinesForTonight([
      opgaver.map((o) => ({ title: o.title, url: o.url, hold: o.holdCode, deadline: o.deadline, deadlineText: o.deadlineText })),
      cached.map((o) => ({ title: o.title, url: o.url, hold: o.hold, deadline: o.deadline, deadlineText: o.deadlineText, status: o.status })),
    ], now, target);
    // Minute ticks matter here: a deadline passing drops off the list.
  }, [opgaver, schoolId, now, target]);

  const doneItems = useMemo(() => homework.map(toDoneItem), [homework]);
  const { doneKeys, toggle: toggleHomework } = useSyncedHomeworkDone(doneItems, schoolId, studentId, 'tonight_homework_toggle');

  const { items: allTodos, loaded: todosLoaded, update: updateTodos } = useTodos(schoolId, studentId);
  useEffect(() => {
    if (!todosLoaded) return;
    const pruned = pruneTodos(allTodos, new Date());
    if (pruned.length !== allTodos.length) updateTodos((current) => pruneTodos(current, new Date()));
    // Prune once per load/day, not on every edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [todosLoaded, dayKey]);
  const todos = useMemo(() => todosForTarget(allTodos, target), [allTodos, target]);

  const openHomework = homework.filter((h) => !doneKeys.has(h.key));
  const doneHomework = homework.filter((h) => doneKeys.has(h.key));
  const openTodos = todos.filter((td) => !td.done);
  const doneTodos = todos.filter((td) => td.done);
  const openCount = openHomework.length + deadlines.length + openTodos.length;
  const doneCount = doneHomework.length + doneTodos.length;
  const total = openCount + doneCount;

  // Expanded in the evening, collapsed in the morning; a manual toggle sticks
  // until the next mode switch.
  const evening = isEveningMode(now);
  const [override, setOverride] = useState<{ evening: boolean; expanded: boolean } | null>(null);
  const expanded = override && override.evening === evening ? override.expanded : evening;
  const listId = `il-tonight-list-${schoolId}`;

  const labels = targetLabels(now, target, t);
  const summary = openCount === 0
    ? t('forside.tonight.summaryNone', { target: labels.inline })
    : openCount === 1
      ? t('forside.tonight.summaryOne', { target: labels.inline })
      : t('forside.tonight.summaryMany', { n: openCount, target: labels.inline });

  return (
    <section
      className={cn(
        'flex flex-col overflow-hidden rounded-xl border bg-card shadow-sm transition-[border-color,box-shadow] duration-200',
        evening ? 'border-primary/30 shadow-[0_1px_2px_oklch(0_0_0/0.04),0_12px_32px_-24px_oklch(0.54_0.2_265/0.45)]' : 'border-border',
      )}
      aria-label={t('forside.tonight.title')}
    >
      <button
        type="button"
        onClick={() => setOverride({ evening, expanded: !expanded })}
        aria-expanded={expanded}
        aria-controls={listId}
        title={expanded ? t('forside.tonight.collapse') : t('forside.tonight.expand')}
        className={cn(
          'group flex w-full cursor-pointer items-center gap-2.5 px-4 py-3 text-left transition-[background-color] duration-150 hover:bg-accent/30',
          evening && 'bg-primary/[0.04]',
        )}
      >
        <div className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Moon size={15} strokeWidth={2} />
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-base font-semibold tracking-[-0.01em] text-foreground">{t('forside.tonight.title')}</span>
          <span className="truncate text-xs text-muted-foreground">
            {expanded ? labels.heading : summary}
          </span>
        </div>
        {total > 0 && (
          <span
            className={cn(
              'inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-semibold tabular-nums leading-none',
              openCount === 0
                ? 'bg-[oklch(0.93_0.06_145)] text-[oklch(0.4_0.14_145)] dark:bg-[oklch(0.26_0.05_145)] dark:text-[oklch(0.78_0.13_145)]'
                : 'bg-muted text-muted-foreground',
            )}
          >
            {t('forside.tonight.progress', { done: doneCount, total })}
          </span>
        )}
        <ChevronDown
          size={16}
          className={cn('shrink-0 text-muted-foreground transition-transform duration-200', expanded && 'rotate-180')}
          aria-hidden
        />
      </button>

      {expanded && (
        <div id={listId} className="flex flex-col animate-[bl-rise_220ms_var(--ease-out)_both]">
          {total > 0 && openCount === 0 && (
            <div className="flex flex-col gap-0.5 border-t border-border/60 bg-[oklch(0.97_0.03_145)] px-4 py-3 dark:bg-[oklch(0.2_0.03_145)]">
              <span className="text-sm font-semibold text-[oklch(0.38_0.13_145)] dark:text-[oklch(0.8_0.12_145)]">{t('forside.tonight.allDone')}</span>
              <span className="text-xs text-[oklch(0.45_0.08_145)] dark:text-[oklch(0.7_0.06_145)]">{t('forside.tonight.allDoneBody')}</span>
            </div>
          )}

          {total === 0 && (
            <div className="flex flex-col gap-0.5 border-t border-border/60 px-4 py-3">
              <span className="text-sm font-medium text-foreground">{t('forside.tonight.emptyTitle')}</span>
              <span className="text-xs text-muted-foreground">{t('forside.tonight.emptyBody')}</span>
            </div>
          )}

          {deadlines.map((deadline) => (
            <DeadlineRow key={deadline.key} deadline={deadline} now={now} t={t} />
          ))}
          {openHomework.map((item) => (
            <HomeworkRow key={item.key} item={item} done={false} onToggle={() => toggleHomework(toDoneItem(item))} t={t} />
          ))}
          {openTodos.map((todo) => (
            <TodoRow
              key={todo.id}
              todo={todo}
              now={now}
              t={t}
              onToggle={() => updateTodos((list) => toggleTodo(list, todo.id, new Date()))}
              onDelete={() => updateTodos((list) => removeTodo(list, todo.id))}
            />
          ))}
          {doneHomework.map((item) => (
            <HomeworkRow key={item.key} item={item} done onToggle={() => toggleHomework(toDoneItem(item))} t={t} />
          ))}
          {doneTodos.map((todo) => (
            <TodoRow
              key={todo.id}
              todo={todo}
              now={now}
              t={t}
              onToggle={() => updateTodos((list) => toggleTodo(list, todo.id, new Date()))}
              onDelete={() => updateTodos((list) => removeTodo(list, todo.id))}
            />
          ))}

          <AddTodoRow
            t={t}
            minDate={dayKey}
            onAdd={(text, date) => updateTodos((list) => addTodo(list, text, date, new Date(), newLocalId()))}
          />
        </div>
      )}
    </section>
  );
}

// ── Rows ──────────────────────────────────────────────────────────────

function HomeworkRow({ item, done, onToggle, t }: { item: TonightHomework; done: boolean; onToggle: () => void; t: TFunction }) {
  return (
    <div className={cn(ROW, done && 'opacity-55')}>
      <TickButton
        done={done}
        onToggle={onToggle}
        tourTarget="homework-check"
        label={`${done ? t('forside.tonight.markNotDone') : t('forside.tonight.markDone')}: ${item.text}`}
      />
      <button
        type="button"
        onClick={() => item.activityUrl && openActivity(item.activityUrl)}
        title={item.fullText}
        className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 text-left"
      >
        <HoldPill hold={item.hold} />
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-sm font-medium leading-[1.5] text-foreground transition-colors duration-150 group-hover/tonight:text-primary',
            done && 'text-muted-foreground line-through decoration-muted-foreground/60',
          )}
        >
          {item.text}
        </span>
        <BookOpen size={13} className="mt-1 shrink-0 text-muted-foreground/50" aria-hidden />
      </button>
    </div>
  );
}

function DeadlineRow({ deadline, now, t }: { deadline: TonightDeadline; now: Date; t: TFunction }) {
  const imminent = deadline.deadline.getTime() - now.getTime() < 24 * 3600_000;
  return (
    <button
      type="button"
      onClick={() => openAssignment(deadline)}
      className={cn(ROW, 'w-full cursor-pointer text-left transition-[background-color] duration-150 hover:bg-accent/30')}
    >
      <span
        className={cn(
          'mt-px inline-flex size-5 shrink-0 items-center justify-center rounded-md',
          imminent
            ? 'bg-[oklch(0.93_0.04_50)] text-[oklch(0.52_0.18_50)] dark:bg-[oklch(0.24_0.04_50)] dark:text-[oklch(0.74_0.15_50)]'
            : 'bg-[oklch(0.95_0.03_80)] text-[oklch(0.52_0.12_80)] dark:bg-[oklch(0.24_0.03_80)] dark:text-[oklch(0.74_0.1_80)]',
        )}
        aria-hidden
      >
        <Upload size={12} strokeWidth={2.25} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="truncate text-sm font-medium leading-[1.4] text-foreground">{deadline.title}</span>
        <span className={cn(
          'text-xs',
          imminent ? 'font-semibold text-[oklch(0.52_0.18_50)] dark:text-[oklch(0.74_0.15_50)]' : 'text-muted-foreground',
        )}>
          {t('forside.tonight.deadline')} · {formatDue(deadline.deadline, now, t)}
        </span>
      </span>
      <HoldPill hold={deadline.hold} />
    </button>
  );
}

function TodoRow({
  todo,
  now,
  t,
  onToggle,
  onDelete,
}: {
  todo: Todo;
  now: Date;
  t: TFunction;
  onToggle: () => void;
  onDelete: () => void;
}) {
  const dateLabel = todo.date ? todoDateLabel(todo.date, now, t) : null;
  return (
    <div className={cn(ROW, todo.done && 'opacity-55')}>
      <TickButton
        done={todo.done}
        onToggle={onToggle}
        label={`${todo.done ? t('forside.tonight.markNotDone') : t('forside.tonight.markDone')}: ${todo.text}`}
      />
      <span
        className={cn(
          'min-w-0 flex-1 break-words text-sm leading-[1.5] text-foreground',
          todo.done && 'text-muted-foreground line-through decoration-muted-foreground/60',
        )}
      >
        {todo.text}
      </span>
      {dateLabel && !todo.done && (
        <span className={cn(
          'mt-0.5 shrink-0 rounded-md px-1.5 py-px text-xs font-medium tabular-nums',
          dateLabel.overdue
            ? 'bg-[oklch(0.94_0.04_25)] text-[oklch(0.5_0.2_25)] dark:bg-[oklch(0.24_0.05_25)] dark:text-[oklch(0.75_0.16_25)]'
            : 'bg-muted text-muted-foreground',
        )}>
          {dateLabel.text}
        </span>
      )}
      <button
        type="button"
        onClick={onDelete}
        aria-label={`${t('forside.tonight.deleteTodo')}: ${todo.text}`}
        title={t('forside.tonight.deleteTodo')}
        className="-my-1 inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-[opacity,background-color,color] duration-150 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/tonight:opacity-100 max-md:opacity-60"
      >
        <X size={14} />
      </button>
    </div>
  );
}

function AddTodoRow({ t, minDate, onAdd }: { t: TFunction; minDate: string; onAdd: (text: string, date: string | null) => void }) {
  const [text, setText] = useState('');
  const [date, setDate] = useState('');
  const [showDate, setShowDate] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const submit = (e?: Event) => {
    e?.preventDefault();
    if (!text.trim()) return;
    onAdd(text, date || null);
    setText('');
    setDate('');
    setShowDate(false);
    inputRef.current?.focus();
  };

  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2 border-t border-border/60 px-4 py-2" title={t('forside.tonight.localOnly')}>
      <Plus size={16} className="shrink-0 text-muted-foreground" aria-hidden />
      <input
        ref={inputRef}
        type="text"
        value={text}
        maxLength={200}
        onInput={(e) => setText((e.target as HTMLInputElement).value)}
        placeholder={t('forside.tonight.addPlaceholder')}
        aria-label={t('forside.tonight.addLabel')}
        className="h-8 min-w-0 flex-1 border-0 bg-transparent p-0 text-sm text-foreground shadow-none outline-none placeholder:text-muted-foreground/70 focus:ring-0"
      />
      {showDate ? (
        <span className="inline-flex items-center gap-1">
          <input
            type="date"
            value={date}
            min={minDate}
            onInput={(e) => setDate((e.target as HTMLInputElement).value)}
            aria-label={t('forside.tonight.pickDate')}
            className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground [color-scheme:light] dark:[color-scheme:dark]"
          />
          <button
            type="button"
            onClick={() => { setDate(''); setShowDate(false); }}
            aria-label={t('forside.tonight.clearDate')}
            title={t('forside.tonight.clearDate')}
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-[background-color,color] duration-150 hover:bg-accent hover:text-foreground"
          >
            <X size={14} />
          </button>
        </span>
      ) : (
        <button
          type="button"
          onClick={() => setShowDate(true)}
          aria-label={t('forside.tonight.pickDate')}
          title={t('forside.tonight.pickDate')}
          className="inline-flex size-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-[background-color,color] duration-150 hover:bg-accent hover:text-foreground"
        >
          <CalendarPlus size={15} />
        </button>
      )}
      {text.trim() && (
        <button
          type="submit"
          className="inline-flex h-8 cursor-pointer items-center rounded-md bg-primary px-3 text-xs font-semibold text-primary-foreground transition-[background-color,transform] duration-150 hover:bg-primary/90 active:scale-[0.96]"
        >
          {t('forside.tonight.addLabel')}
        </button>
      )}
    </form>
  );
}
