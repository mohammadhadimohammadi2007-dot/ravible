"use client";

import { useEffect, useRef, useState } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  COUNTRIES,
  DECADES,
  LANGUAGES,
  MOODS,
  activeFilterCount,
  type MusicFilters,
} from "@/lib/music-filters";

/**
 * Filter button + popover for the search / discovery page. Lets a listener
 * narrow songs by language, mood, release decade, and country. Changes apply
 * immediately (the parent re-runs the filtered search on every change); there
 * is no separate "Apply" step.
 */
export function SearchFilters({
  filters,
  onChange,
  onClear,
}: {
  filters: MusicFilters;
  onChange: (next: MusicFilters) => void;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const count = activeFilterCount(filters);

  // Close on outside click / Escape.
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const set = (patch: Partial<MusicFilters>) => onChange({ ...filters, ...patch });

  return (
    <div ref={wrapRef} className="relative shrink-0">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label="Filters"
        className={cn(
          "relative inline-flex items-center gap-2 rounded-2xl border px-3.5 py-3 text-[13.5px] transition-colors",
          count > 0
            ? "border-iris-500/40 bg-iris-500/[0.08] text-pearl-50"
            : "border-white/[0.08] bg-white/[0.03] text-pearl-200 hover:text-pearl-50 hover:bg-white/[0.06]",
        )}
      >
        <SlidersHorizontal size={16} />
        <span className="hidden sm:inline">Filters</span>
        {count > 0 && (
          <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-iris-500 text-white text-[10px] font-semibold tabular-nums">
            {count}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-2 w-[min(92vw,360px)] card-elevated rounded-2xl shadow-xl z-50 p-4 max-h-[70vh] overflow-y-auto">
          <div className="flex items-center justify-between mb-3">
            <div className="text-[13px] font-medium text-pearl-50">Filter songs</div>
            {count > 0 && (
              <button
                onClick={onClear}
                className="text-[11.5px] text-pearl-400 hover:text-blush-300 transition-colors inline-flex items-center gap-1"
              >
                <X size={11} /> Clear all
              </button>
            )}
          </div>

          {/* Language */}
          <Field label="Language">
            <Select
              value={filters.lang}
              onChange={(v) => set({ lang: v })}
              options={LANGUAGES.map((l) => ({ key: l.key, label: l.label }))}
            />
          </Field>

          {/* Mood */}
          <Field label="Mood">
            <div className="flex flex-wrap gap-1.5">
              {MOODS.map((m) => (
                <Chip
                  key={m.key}
                  active={filters.mood === m.key}
                  onClick={() => set({ mood: m.key })}
                >
                  {m.emoji && <span className="mr-1">{m.emoji}</span>}
                  {m.label.replace("Any mood", "Any")}
                </Chip>
              ))}
            </div>
          </Field>

          {/* Year / decade */}
          <Field label="Release year">
            <div className="flex flex-wrap gap-1.5">
              {DECADES.map((d) => (
                <Chip
                  key={d.key}
                  active={filters.decade === d.key}
                  onClick={() => set({ decade: d.key })}
                >
                  {d.label.replace("Any year", "Any")}
                </Chip>
              ))}
            </div>
          </Field>

          {/* Country */}
          <Field label="Country">
            <Select
              value={filters.country}
              onChange={(v) => set({ country: v })}
              options={COUNTRIES.map((c) => ({ key: c.key, label: c.label }))}
            />
          </Field>

          <p className="mt-1 text-[10.5px] text-pearl-500 leading-relaxed">
            Country and year are exact. Language and mood are best-effort hints —
            we don&apos;t always know a track&apos;s language.
          </p>
        </div>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mb-3.5">
      <div className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-500 mb-1.5">
        {label}
      </div>
      {children}
    </div>
  );
}

function Chip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "rounded-full px-2.5 py-1 text-[12px] border transition-colors",
        active
          ? "border-iris-500/50 bg-iris-500/[0.12] text-pearl-50"
          : "border-white/[0.08] bg-white/[0.02] text-pearl-300 hover:text-pearl-100 hover:border-white/[0.16]",
      )}
    >
      {children}
    </button>
  );
}

function Select({
  value,
  onChange,
  options,
}: {
  value: string;
  onChange: (v: string) => void;
  options: { key: string; label: string }[];
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full rounded-xl border border-white/[0.08] bg-ink-900 px-3 py-2 text-[13px] text-pearl-50 outline-none focus:border-iris-500/40 appearance-none cursor-pointer"
    >
      {options.map((o) => (
        <option key={o.key} value={o.key} className="bg-ink-900 text-pearl-50">
          {o.label}
        </option>
      ))}
    </select>
  );
}
