import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, Pencil, RotateCcw, Sparkles, Search, Palette, SlidersHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import { buttonVariants } from '@/components/ui/button';
import { hydrateHoldMappingsFromSupabase, syncHoldMappingOverrideToSupabase } from '@/lib/hold-mapping-sync';
import { cn } from '@/lib/utils';
import {
  CURATED_HUES,
  getAllHolds,
  pickHoldColorHue,
  resetAllMappings,
  setHoldDisplayName,
  type HoldMappingRow,
} from '@/lib/hold-mapping';
import { useTranslation } from '@/lib/i18n';
import { getLoggedInUserId } from '@/lib/profile-cache';
import { captureFeatureUsedOncePerSession, getDistinctId } from '@/lib/posthog';

// ── Autocomplete suggestions ────────────────────────────────────────────
const SUBJECT_SUGGESTIONS = [
  'Dansk', 'Matematik', 'Engelsk', 'Historie', 'Samfundsfag',
  'Fysik', 'Kemi', 'Biologi', 'Geografi', 'Tysk',
  'Fransk', 'Spansk', 'Latin', 'Religion', 'Filosofi',
  'Psykologi', 'Musik', 'Billedkunst', 'Mediefag', 'Dramatik',
  'Idræt', 'Informatik', 'Design', 'Naturvidenskab', 'Bioteknologi',
  'Oldtidskundskab', 'Erhvervsøkonomi', 'Naturgeografi', 'Astronomi',
  'Teknologi', 'Kultur- og samfundsfag', 'Idéhistorie', 'Erhvervsjura',
  'Virksomhedsøkonomi', 'Afsætning',
  'Almen sprogforståelse', 'Almen studieforberedelse',
  'Studieretningsprojekt', 'Studieretningsopgave',
];

function normalizeForSearch(str: string): string {
  return str.toLocaleLowerCase('da').replace(/[\s\-]+/g, '');
}

function getFilteredSuggestions(query: string, currentName: string): string[] {
  if (!query.trim()) return [];
  const normalizedQuery = normalizeForSearch(query);
  return SUBJECT_SUGGESTIONS
    .filter((s) => s !== currentName && normalizeForSearch(s).includes(normalizedQuery))
    .slice(0, 6);
}

function normalizeHue(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value);
  return ((rounded % 360) + 360) % 360;
}

/** Smooth OKLCH hue ring (conic); module-level to avoid recomputing each render */
const HUE_RING_CONIC = (() => {
  const parts: string[] = [];
  for (let i = 0; i <= 24; i++) {
    const h = Math.round((i / 24) * 360);
    parts.push(`oklch(0.65 0.18 ${h})`);
  }
  return `conic-gradient(from 0deg, ${parts.join(', ')})`;
})();

const HUE_RING_SIZE = 200;
/** Distance from center to thumb (middle of the colored band) */
function hueRingThumbRadiusPx(): number {
  return HUE_RING_SIZE * 0.36;
}

function clientToHue(clientX: number, clientY: number, rect: DOMRect): number {
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const dx = clientX - cx;
  const dy = clientY - cy;
  const deg = Math.atan2(dy, dx) * (180 / Math.PI);
  return normalizeHue(deg + 90);
}

function HueRingPicker({
  value,
  onChange,
  labelledBy,
}: {
  value: number;
  onChange: (hue: number) => void;
  labelledBy: string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);

  const applyFromClient = (clientX: number, clientY: number) => {
    const el = wrapRef.current;
    if (!el) return;
    onChange(clientToHue(clientX, clientY, el.getBoundingClientRect()));
  };

  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    e.preventDefault();
    draggingRef.current = true;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    applyFromClient(e.clientX, e.clientY);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    if (!draggingRef.current) return;
    applyFromClient(e.clientX, e.clientY);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLElement>) => {
    draggingRef.current = false;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      /* already released */
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    const step = e.shiftKey ? 10 : 1;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      onChange(normalizeHue(value - step));
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      onChange(normalizeHue(value + step));
    } else if (e.key === 'Home') {
      e.preventDefault();
      onChange(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      onChange(359);
    }
  };

  const rad = ((value - 90) * Math.PI) / 180;
  const rPx = hueRingThumbRadiusPx();
  const thumbX = Math.cos(rad) * rPx;
  const thumbY = Math.sin(rad) * rPx;

  return (
    <div
      ref={wrapRef}
      role="slider"
      tabIndex={0}
      aria-valuemin={0}
      aria-valuemax={359}
      aria-valuenow={value}
      aria-labelledby={labelledBy}
      className="relative mx-auto cursor-grab touch-none select-none outline-none active:cursor-grabbing focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-popover rounded-full"
      style={{ width: HUE_RING_SIZE, height: HUE_RING_SIZE }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
    >
      <div
        className="pointer-events-none absolute inset-0 rounded-full shadow-[inset_0_0_0_1px_oklch(0_0_0/0.12),0_8px_28px_oklch(0_0_0/0.12)] dark:shadow-[inset_0_0_0_1px_oklch(1_0_0/0.08),0_8px_28px_oklch(0_0_0/0.35)]"
        style={{ background: HUE_RING_CONIC }}
      />
      <div className="pointer-events-none absolute inset-[28%] rounded-full border border-border bg-popover shadow-[inset_0_1px_0_oklch(1_0_0/0.06)]" />
      <div
        className="pointer-events-none absolute left-1/2 top-1/2 size-5 rounded-full border-[2.5px] border-white bg-[oklch(0.65_0.18_var(--thumb-hue,265))] shadow-[0_2px_8px_oklch(0_0_0/0.25),0_0_0_1px_oklch(0_0_0/0.2)]"
        style={
          {
            '--thumb-hue': value,
            transform: `translate(calc(-50% + ${thumbX}px), calc(-50% + ${thumbY}px))`,
          } as React.CSSProperties
        }
      />
      <span className="sr-only">Brug muse eller piletaster for at vælge nuance. Hold Shift for større spring.</span>
    </div>
  );
}

function syncErrorMessage(prefix: string, error: unknown): string {
  const details = error instanceof Error ? error.message : String(error);
  console.warn(`[BetterLectio] ${prefix}:`, details);
  return `${prefix}: ${details}`;
}

// ── Autocomplete input ──────────────────────────────────────────────────
function AutocompleteInput({
  value,
  onCommit,
  onCancel,
  currentName,
}: {
  value: string;
  onCommit: (val: string) => void;
  onCancel: () => void;
  currentName: string;
}) {
  const [editValue, setEditValue] = useState(value);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    const filtered = getFilteredSuggestions(editValue, currentName);
    setSuggestions(filtered);
    setSelectedIndex(-1);
    setShowSuggestions(filtered.length > 0);
  }, [editValue, currentName]);

  const commit = (val?: string) => {
    const finalVal = val ?? editValue;
    const trimmed = finalVal.trim();
    if (trimmed) onCommit(trimmed);
    else onCancel();
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => Math.min(prev + 1, suggestions.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => Math.max(prev - 1, -1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (selectedIndex >= 0 && suggestions[selectedIndex]) {
        commit(suggestions[selectedIndex]);
      } else {
        commit();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    } else if (e.key === 'Tab' && showSuggestions && selectedIndex >= 0) {
      e.preventDefault();
      setEditValue(suggestions[selectedIndex]);
    }
  };

  // Scroll selected item into view
  useEffect(() => {
    if (selectedIndex >= 0 && listRef.current) {
      const items = listRef.current.querySelectorAll('[data-suggestion]');
      items[selectedIndex]?.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex]);

  return (
    <div className="relative" data-hold-autocomplete>
      <input
        ref={inputRef}
        type="text"
        className="w-full rounded-md border border-ring bg-background px-2 py-1 text-sm font-medium text-foreground outline-none ring-2 ring-ring/20"
        value={editValue}
        onInput={(e) => setEditValue((e.target as HTMLInputElement).value)}
        onBlur={() => {
          setTimeout(() => {
            if (!document.activeElement?.closest('[data-hold-autocomplete]')) {
              commit();
            }
          }, 150);
        }}
        onKeyDown={handleKeyDown}
        placeholder="Skriv et fagnavn..."
      />
      {showSuggestions && (
        <div ref={listRef} className="absolute -left-2 top-[calc(100%+4px)] z-60 min-w-[200px] max-w-[280px] overflow-hidden rounded-md border border-border bg-popover p-1 shadow-lg">
          {suggestions.map((suggestion, i) => (
            <button
              key={suggestion}
              data-suggestion
              type="button"
              className={cn(
                'block w-full rounded-md border-0 bg-transparent px-2.5 py-1.5 text-left text-sm text-foreground transition-[color,background-color] duration-150 hover:bg-accent focus:bg-accent',
                i === selectedIndex && 'bg-accent',
              )}
              onMouseDown={(e) => {
                e.preventDefault();
                commit(suggestion);
              }}
              onMouseEnter={() => setSelectedIndex(i)}
            >
              {suggestion}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Hold row ────────────────────────────────────────────────────────────
function HoldRow({
  mapping,
  hiddenFromAssignments,
  onToggleAssignmentVisibility,
  onUpdate,
  onPickHue,
}: {
  mapping: HoldMappingRow;
  hiddenFromAssignments: boolean;
  onToggleAssignmentVisibility: () => void;
  onUpdate: () => void;
  /** Save a hue (null = default colour); also syncs and may switch Fagfarver on. */
  onPickHue: (hue: number | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [showColors, setShowColors] = useState(false);
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [customHue, setCustomHue] = useState<number>(() => normalizeHue(mapping.effectiveHue));
  const colorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showCustomModal) {
      setCustomHue(normalizeHue(mapping.effectiveHue));
    }
  }, [mapping.effectiveHue, showCustomModal]);
  const isCustomHueSelected =
    mapping.colorHue !== null && !CURATED_HUES.includes(normalizeHue(mapping.colorHue));

  // Close color picker on outside click
  useEffect(() => {
    if (!showColors) return;
    const handler = (e: MouseEvent) => {
      if (colorRef.current && !colorRef.current.contains(e.target as Node)) {
        setShowColors(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showColors]);

  const commitEdit = (newName: string) => {
    if (newName !== mapping.displayName) {
      setHoldDisplayName(mapping.id, mapping.kind, newName);
      onUpdate();
      void syncHoldMappingOverrideToSupabase(mapping.id).catch((error) => {
        toast.error(syncErrorMessage('Kunne ikke synkronisere fagnavnet', error));
      });
    }
    setEditing(false);
  };

  return (
    <div className={cn('flex items-center gap-3 px-4 py-2 transition-[color,background-color,opacity] duration-150 hover:bg-accent/30', hiddenFromAssignments && 'opacity-60', showColors && 'relative z-2')}>
      {/* Color dot */}
      <div className="relative shrink-0" ref={colorRef}>
        <button
          type="button"
          className="size-[22px] cursor-pointer rounded-full border-2 border-border bg-[oklch(0.65_0.18_var(--hold-hue,265))] transition-transform hover:scale-[1.18]"
          style={{ '--hold-hue': mapping.effectiveHue } as React.CSSProperties}
          onClick={() => setShowColors(!showColors)}
          title="Skift farve"
        >
          <span className="sr-only">Skift farve</span>
        </button>
        {showColors && (
          <div className="absolute left-[calc(100%+8px)] top-1/2 z-50 -translate-y-1/2 rounded-xl border border-border bg-popover p-2 shadow-lg">
            <div className="mb-2 pl-0.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Vælg farve</div>
            <div className="flex w-[214px] flex-wrap gap-1">
              <button
                type="button"
                className={cn(
                  'inline-flex size-6 items-center justify-center rounded-full border-2 border-border bg-muted/75 text-muted-foreground transition-all hover:scale-[1.2] hover:shadow-[0_0_0_2px_var(--ring)] hover:text-foreground',
                  mapping.colorHue === null && 'border-foreground text-foreground shadow-[0_0_0_2px_var(--ring)]',
                )}
                onClick={(e) => {
                  e.stopPropagation();
                  setShowColors(false);
                  onPickHue(null);
                }}
                title="Standardfarve (nulstil)"
              >
                <RotateCcw className="size-3.5" />
                <span className="sr-only">Standardfarve</span>
              </button>
              {CURATED_HUES.map((hue) => (
                <button
                  key={hue}
                  type="button"
                  className={cn(
                    'size-6 shrink-0 rounded-full border-2.5 border-transparent bg-[oklch(0.65_0.18_var(--swatch-hue,265))] transition-all hover:scale-[1.2]',
                    mapping.colorHue === hue && 'is-active border-foreground',
                  )}
                  style={{ '--swatch-hue': hue } as React.CSSProperties}
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowColors(false);
                    onPickHue(hue);
                  }}
                />
              ))}
              <button
                type="button"
                className={cn(
                  'inline-flex size-6 items-center justify-center rounded-full border-2 border-border bg-muted/75 text-foreground transition-all hover:shadow-[0_0_0_2px_var(--ring)]',
                  isCustomHueSelected && 'border-foreground shadow-[0_0_0_2px_var(--ring)]',
                )}
                onClick={(e) => {
                  e.stopPropagation();
                  setCustomHue(normalizeHue(mapping.effectiveHue));
                  setShowCustomModal(true);
                }}
                title="Vælg brugerdefineret farve"
              >
                <SlidersHorizontal className="size-3.5" />
                <span className="sr-only">Vælg brugerdefineret farve</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Name + code */}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {editing ? (
          <AutocompleteInput
            value={mapping.displayName}
            currentName={mapping.displayName}
            onCommit={(val) => commitEdit(val)}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <button
            type="button"
            className="group -m-0.5 flex w-fit max-w-full items-center gap-2 rounded-md border-0 bg-transparent px-1.5 py-0.5 text-sm text-foreground transition-[color,background-color] duration-150 hover:bg-accent/70"
            onClick={() => setEditing(true)}
            title="Klik for at redigere"
          >
            <span className="min-w-0 truncate font-medium">{mapping.displayName}</span>
            {mapping.autoGuessed ? (
              <Sparkles className="size-[11px] shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-70" />
            ) : (
              <Pencil className="size-[11px] shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-70" />
            )}
          </button>
        )}
        <span className="truncate pl-px font-mono text-xs text-muted-foreground">{mapping.codeLabel}</span>
      </div>

      <button
        type="button"
        className="inline-flex size-10 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground"
        aria-pressed={hiddenFromAssignments}
        aria-label={hiddenFromAssignments ? `Vis ${mapping.displayName} i Opgaver` : `Skjul ${mapping.displayName} fra Opgaver`}
        title={hiddenFromAssignments ? 'Vis i Opgaver' : 'Skjul fra Opgaver'}
        onClick={onToggleAssignmentVisibility}
      >
        {hiddenFromAssignments ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>

      {showCustomModal && (
        <div className="fixed inset-0 z-220 flex items-center justify-center p-4" role="presentation">
          <button
            type="button"
            className="absolute inset-0 bg-[oklch(0_0_0/0.45)] backdrop-blur-[2px]"
            onClick={() => setShowCustomModal(false)}
            aria-label="Luk dialog"
          />
          <div
            className="relative flex w-full max-w-[420px] flex-col gap-3 rounded-xl border border-border bg-popover p-4 shadow-xl"
            role="dialog"
            aria-modal="true"
            aria-label="Vælg brugerdefineret farve"
          >
            <div className="flex flex-col gap-1">
              <h3 id={`custom-hue-title-${mapping.kind}-${mapping.id}`} className="m-0 text-[0.95rem] font-semibold text-foreground">
                Brugerdefineret farve
              </h3>
              <p className="m-0 text-sm text-muted-foreground">
                Træk på ringen for at vælge nuance, eller tast et tal (0–359).
              </p>
            </div>

            <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 rounded-lg border border-border bg-muted/45 px-3 py-3">
              <HueRingPicker
                value={customHue}
                onChange={setCustomHue}
                labelledBy={`custom-hue-title-${mapping.kind}-${mapping.id}`}
              />
              <div className="flex shrink-0 flex-col items-center gap-2 sm:items-end">
                <div
                  className="size-12 rounded-full border-2 border-border bg-[oklch(0.65_0.18_var(--custom-hue,265))] shadow-inner"
                  style={{ '--custom-hue': customHue } as React.CSSProperties}
                  aria-hidden
                />
                <label className="flex w-full flex-col gap-1 sm:w-[min(100%,7.5rem)]" htmlFor={`custom-hue-num-${mapping.kind}-${mapping.id}`}>
                  <span className="text-xs font-semibold text-muted-foreground">Nuance (°)</span>
                  <input
                    id={`custom-hue-num-${mapping.kind}-${mapping.id}`}
                    type="number"
                    min={0}
                    max={359}
                    step={1}
                    value={customHue}
                    onInput={(e) => setCustomHue(normalizeHue(Number((e.target as HTMLInputElement).value)))}
                    className="w-full rounded-md border border-border bg-background px-2.5 py-2 text-center font-mono text-sm text-foreground tabular-nums outline-none transition-[border-color,box-shadow] focus:border-ring focus:ring-2 focus:ring-ring/25"
                  />
                </label>
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'cursor-pointer')}
                onClick={() => setShowCustomModal(false)}
              >
                Annuller
              </button>
              <button
                type="button"
                className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'cursor-pointer')}
                onClick={() => {
                  setShowCustomModal(false);
                  setShowColors(false);
                  onPickHue(null);
                }}
              >
                Standard
              </button>
              <button
                type="button"
                className={cn(buttonVariants({ size: 'sm' }), 'cursor-pointer')}
                onClick={() => {
                  setShowCustomModal(false);
                  setShowColors(false);
                  onPickHue(normalizeHue(customHue));
                }}
              >
                Gem farve
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Main editor ─────────────────────────────────────────────────────────
export function HoldMappingEditor({
  hiddenSubjectKeys,
  onHiddenSubjectKeysChange,
  subjectColorsEnabled = true,
  onEnableSubjectColors,
}: {
  hiddenSubjectKeys: string[];
  onHiddenSubjectKeysChange: (keys: string[]) => void;
  /** `schedule.subjectColors`: picked hues only show in the schedule while this is on. */
  subjectColorsEnabled?: boolean;
  /** Turns `schedule.subjectColors` on through the caller's settings update path. */
  onEnableSubjectColors?: () => void;
}) {
  const { t } = useTranslation();
  useEffect(() => {
    const studentId = getLoggedInUserId();
    if (!studentId) return;
    captureFeatureUsedOncePerSession('hold_mapping_editor', getDistinctId(studentId));
  }, []);

  const [, setTick] = useState(0);
  const [filter, setFilter] = useState('');
  const hiddenSubjectKeySet = new Set(hiddenSubjectKeys);
  const forceUpdate = () => setTick((tick) => tick + 1);

  // Without an enable callback there is nothing to switch on, so the editor
  // behaves as if subject colours were on (no notice, no auto-enable).
  const colorsOff = Boolean(onEnableSubjectColors) && !subjectColorsEnabled;

  const enableSubjectColors = () => {
    if (!onEnableSubjectColors) return;
    onEnableSubjectColors();
    // Bricks are painted once per page load, so the colours show after a reload.
    toast.success(t('holdColors.enabledToast'), {
      action: { label: t('holdColors.reload'), onClick: () => window.location.reload() },
      duration: 8000,
    });
  };

  const pickHue = (mapping: HoldMappingRow, hue: number | null) => {
    pickHoldColorHue(mapping.id, mapping.kind, hue, {
      subjectColorsEnabled: !colorsOff,
      enableSubjectColors,
    });
    forceUpdate();
    void syncHoldMappingOverrideToSupabase(mapping.id).catch((error) => {
      toast.error(syncErrorMessage('Kunne ikke synkronisere farven', error));
    });
  };

  const colorsOffNotice = colorsOff ? (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border bg-muted/45 px-4 py-3"
    >
      <Palette className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <p className="m-0 min-w-0 flex-1 text-sm text-foreground">{t('holdColors.offNotice')}</p>
      <button
        type="button"
        onClick={enableSubjectColors}
        className={cn(buttonVariants({ size: 'sm' }), 'cursor-pointer')}
      >
        {t('holdColors.turnOn')}
      </button>
    </div>
  ) : null;

  const toggleAssignmentVisibility = (subjectKey: string) => {
    const next = new Set(hiddenSubjectKeys);
    if (next.has(subjectKey)) next.delete(subjectKey);
    else next.add(subjectKey);
    onHiddenSubjectKeysChange([...next]);
  };

  useEffect(() => {
    let cancelled = false;
    void hydrateHoldMappingsFromSupabase().then((changed) => {
      if (changed && !cancelled) {
        forceUpdate();
      }
    }).catch(() => {
      // Ignore auth/offline errors; local mappings still work.
    });

    return () => {
      cancelled = true;
    };
  }, []);

  const allRows = getAllHolds();

  const filteredRows = filter.trim()
    ? allRows.filter((row) => {
        const q = normalizeForSearch(filter);
        return (
          normalizeForSearch(row.displayName).includes(q) ||
          normalizeForSearch(row.codeLabel).includes(q)
        );
      })
    : allRows;

  const subjects = filteredRows;

  const handleResetAll = () => {
    resetAllMappings();
    forceUpdate();
    void Promise.all(allRows.map((row) => syncHoldMappingOverrideToSupabase(row.id))).catch((error) => {
      toast.error(syncErrorMessage('Kunne ikke synkronisere nulstillingen', error));
    });
  };

  if (allRows.length === 0) {
    return (
      <div className="flex flex-col gap-5">
        {colorsOffNotice}
        <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
          <div className="mb-4 flex size-14 items-center justify-center rounded-2xl bg-muted/60">
            <Palette className="size-8 text-muted-foreground" />
          </div>
          <p className="text-sm font-medium text-foreground">Ingen fag fundet endnu</p>
          <p className="text-sm text-muted-foreground mt-1">
            Besøg dit skema, opgaver eller lektier for at registrere flere holdnøgler.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {colorsOffNotice}

      {/* Header */}
      <div className="flex flex-col gap-3">
        <div>
          <p className="text-sm text-muted-foreground">
            Klik på et fagnavn for at omdøbe den normaliserede holdnøgle, vælg farve på cirklen, eller brug øjet til at skjule faget fra Opgaver.
            Alle klassevarianter som fx 1x MA og L2d MA samles automatisk under samme nøgle. Hold uden kendt fagkode (fx valgfag på tværs af klasser) vises enkeltvis.
          </p>
        </div>

        {/* Search */}
        <div className="relative">
          <Search className="absolute left-3 top-1/2 size-[15px] -translate-y-1/2 text-muted-foreground pointer-events-none" />
          <input
            type="text"
            className="w-full rounded-lg border border-border bg-background py-2 pl-9 pr-3 text-sm text-foreground outline-none transition placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
            placeholder="Filtrer fag eller holdnøgle..."
            value={filter}
            onInput={(e) => setFilter((e.target as HTMLInputElement).value)}
          />
        </div>
      </div>

      {/* Mappings section */}
      {subjects.length > 0 && (
        <div className="flex flex-col overflow-visible rounded-xl border border-border bg-card">
          <div className="flex items-center justify-between border-b border-border bg-muted/35 px-4 py-2.5">
            <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Fag og holdnøgler</span>
            <span className="rounded-full bg-muted/70 px-2 py-0.5 text-xs font-semibold text-muted-foreground">{subjects.length}</span>
          </div>
          <div className="flex flex-col [&>*+*]:border-t [&>*+*]:border-border/60">
            {subjects.map((mapping) => (
              <HoldRow
                key={`${mapping.kind}:${mapping.id}`}
                mapping={mapping}
                hiddenFromAssignments={hiddenSubjectKeySet.has(mapping.subjectKey)}
                onToggleAssignmentVisibility={() => toggleAssignmentVisibility(mapping.subjectKey)}
                onUpdate={forceUpdate}
                onPickHue={(hue) => pickHue(mapping, hue)}
              />
            ))}
          </div>
        </div>
      )}

      {/* No results */}
      {filteredRows.length === 0 && filter.trim() && (
        <p className="text-sm text-muted-foreground text-center py-8">
          Ingen fag eller holdnøgler matcher "{filter}"
        </p>
      )}

      {/* Reset */}
      <div className="flex justify-end">
        <button
          type="button"
          onClick={handleResetAll}
          className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'cursor-pointer')}
        >
          <RotateCcw className="size-3.5 mr-1.5" />
          Nulstil alle navne og farver
        </button>
      </div>
    </div>
  );
}
