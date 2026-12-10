"use client";

import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Building2, CalendarDays, CircleDot, Briefcase, UserRound } from "lucide-react";
import { useCrm } from "../CrmProvider";
import { FilterGroup } from "../FiltersBar";
import { ColumnsMenu } from "../ColumnVisibility";
import {
  CrmTable,
  FullscreenButton,
  FullscreenExitFab,
  PasteProgressOverlay,
  isModalOpen,
  useFullscreen,
} from "../shared";
import { parseDateInput } from "@/lib/crm";

/**
 * Assigned Compliance — a standalone hand-off list. Candidates here are NOT
 * CRM candidates: no PO, installments, follow-ups or automations. The manager
 * adds them and picks which compliance user each one goes to. Everything talks
 * to /api/assigned-candidates only.
 */

type Row = {
  id: string;
  name: string;
  phoneNumber: string;
  complianceStatus: string;
  floor: string;
  month: string; // YYYY-MM
  offerAmount: number | null;
  employmentType: string; // "" | "Full Time" | "Contract"
  startDate: string; // YYYY-MM-DD
  assignedTo: string;
  createdBy: string;
  createdAt: string | null;
  /**
   * Set only on a blank row added with "Add Row (Top/Bottom)" (or created by a
   * paste with no name). It lives in this browser until it has a name — the
   * server needs one — and then it is saved and this flag goes away.
   */
  pendingAt?: "top" | "bottom";
};

/** String-valued form state shared by the add form and row editing. */
type Draft = {
  name: string;
  phoneNumber: string;
  complianceStatus: string;
  floor: string;
  month: string;
  offerAmount: string;
  employmentType: string;
  startDate: string;
};

const UNASSIGNED = "__unassigned__";

type Filters = {
  assigned: string;
  status: string;
  floor: string;
  month: string;
  type: string;
};
const noFilters: Filters = {
  assigned: "",
  status: "",
  floor: "",
  month: "",
  type: "",
};
const TYPES = ["Full Time", "Contract"] as const;

const inputCls =
  "rounded-[var(--radius)] border border-border bg-input px-3 py-2 text-sm text-foreground outline-none focus:border-primary";
const emptyDraft: Draft = {
  name: "",
  phoneNumber: "",
  complianceStatus: "",
  floor: "",
  month: "",
  offerAmount: "",
  employmentType: "",
  startDate: "",
};

function fmtMonth(m: string) {
  if (!m) return "—";
  const d = new Date(m + "-01T00:00:00");
  return Number.isNaN(d.getTime())
    ? m
    : d.toLocaleDateString(undefined, { month: "short", year: "numeric" });
}

// ---------------------------------------------------------------------------
// Sheet grid (select / copy / paste / clear / add rows) — same workflow as the
// Master P.O Sheet. Columns are addressed by position, left to right, exactly
// as they appear in the table.
// ---------------------------------------------------------------------------

type CellPos = { row: number; col: number };
type Rect = { r0: number; r1: number; c0: number; c1: number };
type GridKey = keyof Draft | "assignedTo";
/** Text values by column, as typed / pasted (offerAmount "" = not set). */
type Fields = Partial<Record<GridKey, string>>;

const TMP = "tmp-";
const isTmp = (id: string) => id.startsWith(TMP);

// Mirrors the limits enforced by the API (src/lib/assigned-candidates.ts).
const clean = (s: string, max: number) =>
  s.replace(/\s+/g, " ").trim().slice(0, max);

const MONTH_NAMES = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

/** "2026-12", "Dec 2026", "December 26", "12/2026", "2026-12-05" → "2026-12". */
function parseMonthText(raw: string): string | null {
  const s = raw.trim();
  if (!s) return "";
  const ym = (y: number, m: number) =>
    y >= 1900 && y <= 2999 && m >= 1 && m <= 12
      ? `${y}-${String(m).padStart(2, "0")}`
      : null;
  let m = s.match(/^(\d{4})[-/.](\d{1,2})(?:[-/.]\d{1,2})?$/);
  if (m) return ym(+m[1], +m[2]);
  m = s.match(/^(\d{1,2})[-/.](\d{4})$/);
  if (m) return ym(+m[2], +m[1]);
  m = s.match(/^([a-z]{3,9})\.?[\s,.\-/]*(\d{2}|\d{4})$/i);
  if (m) {
    const word = m[1].toLowerCase();
    const i = MONTH_NAMES.findIndex(
      (n) => n.startsWith(word) || (word === "sept" && n === "september")
    );
    if (i >= 0) return ym(m[2].length === 2 ? 2000 + +m[2] : +m[2], i + 1);
  }
  const d = parseDateInput(s);
  return d ? d.slice(0, 7) : null;
}

type GridCol = {
  key: GridKey;
  /** Text copied out of a cell. */
  getText: (r: Row) => string;
  /** Pasted text → the value to store, or null when it can't be read. */
  parse: (raw: string, users: string[]) => string | null;
};

// Order must match the <th>/<td> order in the table below.
const GRID_COLS: GridCol[] = [
  { key: "name", getText: (r) => r.name, parse: (v) => clean(v, 120) },
  {
    key: "phoneNumber",
    getText: (r) => r.phoneNumber,
    parse: (v) => clean(v, 40),
  },
  {
    key: "complianceStatus",
    getText: (r) => r.complianceStatus,
    parse: (v) => clean(v, 60),
  },
  { key: "floor", getText: (r) => r.floor, parse: (v) => clean(v, 60) },
  { key: "month", getText: (r) => r.month, parse: (v) => parseMonthText(v) },
  {
    key: "offerAmount",
    getText: (r) => (r.offerAmount === null ? "" : String(r.offerAmount)),
    parse: (v) => {
      const s = v.replace(/rs\.?|inr|[₹$€£,\s]/gi, "");
      if (!s) return "";
      const n = Number(s);
      return Number.isFinite(n) && n >= 0 ? String(n) : null;
    },
  },
  {
    key: "employmentType",
    getText: (r) => r.employmentType,
    parse: (v) => {
      const s = v.toLowerCase().replace(/[^a-z]/g, "");
      if (!s) return "";
      if (s === "ft" || s.startsWith("full")) return "Full Time";
      if (s.startsWith("contract")) return "Contract";
      return null;
    },
  },
  {
    key: "startDate",
    getText: (r) => r.startDate,
    parse: (v) => {
      if (!v) return "";
      return parseDateInput(v) || null;
    },
  },
  {
    key: "assignedTo",
    getText: (r) => r.assignedTo,
    parse: (v, users) => {
      const s = v.trim();
      if (!s) return "";
      return users.find((u) => u.toLowerCase() === s.toLowerCase()) ?? null;
    },
  },
];

const GRID_HEADS = [
  "Name",
  "Number",
  "Compliance Status",
  "Floor",
  "Month",
  "Offer Amount",
  "Full Time / Contract",
  "Start Date",
  "Assigned to",
];

const nowMs = () => Date.now();

/** A copy of `r` with the given text values applied. */
function withFields(r: Row, f: Fields): Row {
  const next: Row = { ...r };
  for (const [k, v] of Object.entries(f) as [GridKey, string][]) {
    if (k === "offerAmount") next.offerAmount = v === "" ? null : Number(v);
    else next[k] = v;
  }
  return next;
}

const colText = (r: Row, key: GridKey) =>
  GRID_COLS.find((c) => c.key === key)!.getText(r);

/** Run async jobs `size` at a time. */
async function runPool(jobs: (() => Promise<void>)[], size: number) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, jobs.length) }, async () => {
      while (i < jobs.length) {
        const job = jobs[i++];
        await job();
      }
    })
  );
}

// True when focus is in a field the user can type into. Date / month pickers
// don't count: a native paste does nothing useful there, so a pasted value
// goes to the selected cell instead.
function isEditingText(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  if (el.tagName !== "INPUT") return false;
  const type = (el as HTMLInputElement).type;
  return ![
    "checkbox",
    "radio",
    "button",
    "submit",
    "reset",
    "date",
    "month",
  ].includes(type);
}

/** The eight fields as { label, input } — one source for add form and row edit. */
function fieldInputs(
  draft: Draft,
  onChange: (patch: Partial<Draft>) => void,
  cls: string
): { label: string; input: React.ReactNode }[] {
  return [
    {
      label: "Name",
      input: (
        <input
          required
          maxLength={120}
          value={draft.name}
          onChange={(e) => onChange({ name: e.target.value })}
          className={cls}
          placeholder="Name"
          aria-label="Name"
        />
      ),
    },
    {
      label: "Number",
      input: (
        <input
          maxLength={40}
          value={draft.phoneNumber}
          onChange={(e) => onChange({ phoneNumber: e.target.value })}
          className={cls}
          placeholder="Number"
          aria-label="Number"
        />
      ),
    },
    {
      label: "Compliance Status",
      input: (
        <input
          maxLength={60}
          value={draft.complianceStatus}
          onChange={(e) => onChange({ complianceStatus: e.target.value })}
          className={cls}
          placeholder="Compliance status"
          aria-label="Compliance status"
        />
      ),
    },
    {
      label: "Floor",
      input: (
        <input
          maxLength={60}
          value={draft.floor}
          onChange={(e) => onChange({ floor: e.target.value })}
          className={cls}
          placeholder="Floor"
          aria-label="Floor"
        />
      ),
    },
    {
      label: "Month",
      input: (
        <input
          type="month"
          value={draft.month}
          onChange={(e) => onChange({ month: e.target.value })}
          className={cls}
          aria-label="Month"
        />
      ),
    },
    {
      label: "Offer Amount",
      input: (
        <input
          type="number"
          min={0}
          step="any"
          inputMode="decimal"
          value={draft.offerAmount}
          onChange={(e) => onChange({ offerAmount: e.target.value })}
          className={cls}
          placeholder="Offer amount"
          aria-label="Offer amount"
        />
      ),
    },
    {
      label: "Full Time / Contract",
      input: (
        <select
          value={draft.employmentType}
          onChange={(e) => onChange({ employmentType: e.target.value })}
          className={cls}
          aria-label="Full time or contract"
        >
          <option value="">Not set</option>
          {TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      ),
    },
    {
      label: "Start Date",
      input: (
        <input
          type="date"
          value={draft.startDate}
          onChange={(e) => onChange({ startDate: e.target.value })}
          className={cls}
          aria-label="Start date"
        />
      ),
    },
  ];
}

/**
 * Always-editable cell, same pattern as the Master / Compliance sheets: an
 * uncontrolled input that saves when you leave it (Enter also saves, Esc
 * puts the old value back). Date / month pickers save as soon as a value is
 * chosen. `cellKey` + value re-mounts the input when the stored value changes.
 */
function CellInput({
  value,
  onCommit,
  cellKey,
  type,
  placeholder,
  inputMode,
  className = "sheet-cell",
  commitOnChange,
}: {
  value: string;
  onCommit: (next: string) => void;
  cellKey: string;
  type?: "month" | "date";
  placeholder?: string;
  inputMode?: "decimal";
  className?: string;
  commitOnChange?: boolean;
}) {
  return (
    <input
      key={cellKey + "-" + value}
      className={className}
      type={type}
      inputMode={inputMode}
      placeholder={placeholder}
      defaultValue={value}
      onFocus={(e) => {
        if (!type) e.target.select();
      }}
      onChange={(e) => {
        if (commitOnChange && e.target.value !== value) onCommit(e.target.value);
      }}
      onBlur={(e) => {
        if (!commitOnChange && e.target.value !== value) onCommit(e.target.value);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          // Revert this cell only - do not let the page-level Esc leave full screen.
          e.stopPropagation();
          e.currentTarget.value = value;
          e.currentTarget.blur();
        }
      }}
    />
  );
}

export function AssignedCompliance() {
  const { toast: crmToast, assignableUsers } = useCrm();
  // Opens straight into full screen (Esc / the button leaves it).
  const { fullscreen, toggleFullscreen, shellCls } = useFullscreen();
  // The full-screen layer sits above the CRM toast stack, so mirror every
  // message in a notice on this page; otherwise errors would be invisible.
  const [notice, setNotice] = useState<{ msg: string; type: string } | null>(
    null
  );
  const toast = useCallback(
    (msg: string, type?: Parameters<typeof crmToast>[1]) => {
      crmToast(msg, type);
      setNotice({ msg, type: type || "info" });
    },
    [crmToast]
  );
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 3500);
    return () => clearTimeout(t);
  }, [notice]);
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<Draft>(emptyDraft);
  const [formAssignee, setFormAssignee] = useState("");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<Filters>(noFilters);
  const [showAdd, setShowAdd] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkTarget, setBulkTarget] = useState("");
  // Bumped when a save fails so every cell re-mounts with the stored value.
  const [resetTick, setResetTick] = useState(0);

  // Sheet grid plumbing (see "Sheet grid" above).
  const scrollRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<Row[]>([]);
  useEffect(() => {
    rowsRef.current = rows;
  }, [rows]);
  const tmpSeq = useRef(0);
  // Blank rows whose first save is on its way (stops a second POST).
  const inFlight = useRef(new Set<string>());
  const [pasteProgress, setPasteProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);

  // Bump to re-fetch. `loading` starts true, so only the first load shows the
  // placeholder; later reloads (after bulk actions) swap rows in place.
  const [reloadKey, setReloadKey] = useState(0);
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/assigned-candidates");
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to load");
        if (cancelled) return;
        // Blank rows that were never saved stay where they were added.
        setRows((prev) => [
          ...prev.filter((r) => r.pendingAt === "top"),
          ...((data.candidates || []) as Row[]),
          ...prev.filter((r) => r.pendingAt === "bottom"),
        ]);
        setSelected(new Set());
      } catch (err) {
        if (!cancelled) {
          toast(err instanceof Error ? err.message : "Failed to load", "error");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reloadKey, toast]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((r) => {
      // A blank row you just added must not vanish behind a filter / search.
      if (r.pendingAt) return true;
      if (filters.assigned === UNASSIGNED && r.assignedTo) return false;
      if (
        filters.assigned &&
        filters.assigned !== UNASSIGNED &&
        r.assignedTo !== filters.assigned
      ) {
        return false;
      }
      if (filters.status && r.complianceStatus !== filters.status) return false;
      if (filters.floor && r.floor !== filters.floor) return false;
      if (filters.month && r.month !== filters.month) return false;
      if (filters.type && r.employmentType !== filters.type) return false;
      if (!q) return true;
      return [
        r.name,
        r.phoneNumber,
        r.complianceStatus,
        r.floor,
        fmtMonth(r.month),
        r.employmentType,
        r.assignedTo,
      ].some((v) => v.toLowerCase().includes(q));
    });
  }, [rows, query, filters]);

  // Dropdown choices come from this page's own rows (never CRM data).
  const options = useMemo(() => {
    const uniq = (vals: string[]) =>
      [...new Set(vals.filter(Boolean))].sort((a, b) => a.localeCompare(b));
    return {
      assigned: uniq([...assignableUsers, ...rows.map((r) => r.assignedTo)]),
      status: uniq(rows.map((r) => r.complianceStatus)),
      floor: uniq(rows.map((r) => r.floor)),
      month: uniq(rows.map((r) => r.month)).sort().reverse(),
    };
  }, [rows, assignableUsers]);
  const filtersActive = Object.values(filters).some(Boolean);

  const unassignedCount = useMemo(
    () => rows.filter((r) => !r.pendingAt && !r.assignedTo).length,
    [rows]
  );
  // Counts shown in the title leave out unsaved blank rows.
  const savedTotal = useMemo(
    () => rows.filter((r) => !r.pendingAt).length,
    [rows]
  );
  const savedVisible = useMemo(
    () => visible.filter((r) => !r.pendingAt).length,
    [visible]
  );

  const visibleIds = visible.map((r) => r.id);
  const allVisibleSelected =
    visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));

  const toggleOne = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleAllVisible = () =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) visibleIds.forEach((id) => next.delete(id));
      else visibleIds.forEach((id) => next.add(id));
      return next;
    });

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/assigned-candidates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, assignedTo: formAssignee }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not add candidate");
      setRows((prev) => [data.candidate as Row, ...prev]);
      setForm(emptyDraft);
      toast("Candidate added", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not add candidate", "error");
    } finally {
      setBusy(false);
    }
  };

  // ---- Blank rows & multi-cell saving (sheet grid) -------------------------

  const blankRow = (at: "top" | "bottom", f: Fields = {}): Row =>
    withFields(
      {
        id: `${TMP}${++tmpSeq.current}`,
        name: "",
        phoneNumber: "",
        complianceStatus: "",
        floor: "",
        month: "",
        offerAmount: null,
        employmentType: "",
        startDate: "",
        assignedTo: "",
        createdBy: "",
        createdAt: null,
        pendingAt: at,
      },
      f
    );

  const postRow = async (r: Row): Promise<Row> => {
    const res = await fetch("/api/assigned-candidates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: r.name,
        phoneNumber: r.phoneNumber,
        complianceStatus: r.complianceStatus,
        floor: r.floor,
        month: r.month,
        offerAmount: r.offerAmount ?? "",
        employmentType: r.employmentType,
        startDate: r.startDate,
        assignedTo: r.assignedTo,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Could not add candidate");
    return data.candidate as Row;
  };

  const patchRemote = async (id: string, f: Fields): Promise<Row> => {
    const res = await fetch(`/api/assigned-candidates/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(f),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Could not save");
    return data.candidate as Row;
  };

  /** Save a blank row once it has a name (the server requires one). */
  const savePending = async (r: Row) => {
    if (!r.pendingAt || !r.name.trim() || inFlight.current.has(r.id)) return;
    inFlight.current.add(r.id);
    try {
      const saved = await postRow(r);
      const latest = rowsRef.current.find((x) => x.id === r.id);
      setRows((rs) => rs.map((x) => (x.id === r.id ? saved : x)));
      // Anything typed while the request was on its way.
      const diff: Fields = {};
      if (latest) {
        for (const c of GRID_COLS) {
          if (c.getText(latest) !== c.getText(r)) diff[c.key] = c.getText(latest);
        }
        if (!diff.name) delete diff.name;
      }
      if (Object.keys(diff).length) {
        const fixed = await patchRemote(saved.id, diff);
        setRows((rs) =>
          rs.map((x) => (x.id === saved.id ? { ...x, ...fixed } : x))
        );
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not add candidate", "error");
    } finally {
      inFlight.current.delete(r.id);
    }
  };

  const editPending = (id: string, f: Fields) => {
    const cur = rowsRef.current.find((r) => r.id === id);
    if (!cur) return;
    const next = withFields(cur, f);
    setRows((rs) => rs.map((r) => (r.id === id ? next : r)));
    void savePending(next);
  };

  const addRow = (position: "top" | "bottom") => {
    const blank = blankRow(position);
    setRows((rs) => (position === "top" ? [blank, ...rs] : [...rs, blank]));
    // Bring the new blank row into view, ready to paste into.
    requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (el) el.scrollTop = position === "top" ? 0 : el.scrollHeight;
    });
  };

  /**
   * Apply cell edits to existing rows (paste / clear). The sheet updates at
   * once; saved rows are then PATCHed a few at a time, blank rows are created
   * as soon as they have a name. Resolves to how many rows failed to save.
   */
  const applyEdits = async (edits: Map<string, Fields>): Promise<number> => {
    if (!edits.size) return 0;
    const byId = new Map(rowsRef.current.map((r) => [r.id, r]));
    setRows((rs) =>
      rs.map((r) => {
        const f = edits.get(r.id);
        return f ? withFields(r, f) : r;
      })
    );
    let failed = 0;
    let firstError = "";
    const jobs: (() => Promise<void>)[] = [];
    for (const [id, f] of edits) {
      const row = byId.get(id);
      if (!row) continue;
      if (row.pendingAt) {
        const next = withFields(row, f);
        if (next.name.trim()) jobs.push(() => savePending(next));
        continue;
      }
      jobs.push(async () => {
        try {
          const saved = await patchRemote(id, f);
          setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...saved } : r)));
        } catch (err) {
          failed += 1;
          if (!firstError) {
            firstError = err instanceof Error ? err.message : "Could not save";
          }
        }
      });
    }
    await runPool(jobs, 6);
    if (failed) {
      toast(`${failed} row(s) could not be saved: ${firstError}`, "error");
      reload(); // show what the server really has
    }
    return failed;
  };

  /** Save one cell. The row is replaced with what the server stored. */
  const updateField = async (id: string, field: keyof Draft, value: string) => {
    if (isTmp(id)) {
      editPending(id, { [field]: value } as Fields);
      return;
    }
    try {
      const res = await fetch(`/api/assigned-candidates/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: value }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not save");
      setRows((rs) =>
        rs.map((r) => (r.id === id ? { ...r, ...(data.candidate as Row) } : r))
      );
    } catch (err) {
      setResetTick((t) => t + 1);
      toast(err instanceof Error ? err.message : "Could not save", "error");
    }
  };

  const assignOne = async (id: string, assignedTo: string) => {
    if (isTmp(id)) {
      editPending(id, { assignedTo });
      return;
    }
    const prev = rows;
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, assignedTo } : r)));
    try {
      const res = await fetch(`/api/assigned-candidates/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assignedTo }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not assign");
    } catch (err) {
      setRows(prev);
      toast(err instanceof Error ? err.message : "Could not assign", "error");
    }
  };

  const bulk = async (action: "assign" | "delete") => {
    const all = [...selected];
    if (!all.length) return;
    if (
      action === "delete" &&
      !window.confirm(`Remove ${all.length} selected candidate(s) from this list?`)
    ) {
      return;
    }
    if (action === "assign" && !bulkTarget) {
      toast("Pick a compliance user first", "info");
      return;
    }
    // Unsaved blank rows only exist in this browser - handle them here and
    // send just the saved ones to the server.
    const tmpIds = new Set(all.filter(isTmp));
    const ids = all.filter((id) => !isTmp(id));
    if (tmpIds.size) {
      setRows((rs) =>
        action === "delete"
          ? rs.filter((r) => !tmpIds.has(r.id))
          : rs.map((r) =>
              tmpIds.has(r.id)
                ? { ...r, assignedTo: bulkTarget === UNASSIGNED ? "" : bulkTarget }
                : r
            )
      );
    }
    if (!ids.length) {
      setSelected(new Set());
      toast(
        action === "delete"
          ? `${tmpIds.size} removed`
          : bulkTarget === UNASSIGNED
            ? `${tmpIds.size} unassigned`
            : `${tmpIds.size} assigned to ${bulkTarget}`,
        "success"
      );
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/assigned-candidates/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ids,
          assignedTo: bulkTarget === UNASSIGNED ? "" : bulkTarget,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Bulk action failed");
      toast(
        action === "delete"
          ? `${data.count + tmpIds.size} removed`
          : bulkTarget === UNASSIGNED
            ? `${all.length} unassigned`
            : `${all.length} assigned to ${bulkTarget}`,
        "success"
      );
      reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Bulk action failed", "error");
    } finally {
      setBusy(false);
    }
  };

  // ---- Range selection, copy, paste (same workflow as Master P.O Sheet) ------
  // Selection works on positions in the rows currently shown (`visible`), so
  // a filtered / searched list copies and pastes exactly what you see.
  const lastCol = GRID_COLS.length - 1;
  const [ranges, setRanges] = useState<Rect[]>([]);
  const [liveAnchor, setLiveAnchor] = useState<CellPos | null>(null);
  const [liveFocus, setLiveFocus] = useState<CellPos | null>(null);
  const draggingRef = useRef(false);
  const dragModeRef = useRef<"cell" | "row" | "col">("cell");
  const lastPasteRef = useRef({ text: "", at: 0 });

  useEffect(() => {
    const up = () => {
      draggingRef.current = false;
    };
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);

  // Drop the selection when the shown rows change size underneath it.
  const [prevListLength, setPrevListLength] = useState(visible.length);
  if (prevListLength !== visible.length) {
    setPrevListLength(visible.length);
    if (ranges.length || liveAnchor || liveFocus) {
      setRanges([]);
      setLiveAnchor(null);
      setLiveFocus(null);
    }
  }

  const liveRect: Rect | null =
    liveAnchor && liveFocus
      ? {
          r0: Math.min(liveAnchor.row, liveFocus.row),
          r1: Math.max(liveAnchor.row, liveFocus.row),
          c0: Math.min(liveAnchor.col, liveFocus.col),
          c1: Math.max(liveAnchor.col, liveFocus.col),
        }
      : null;
  const allRects = liveRect ? [...ranges, liveRect] : ranges;
  const hasSelection = allRects.length > 0;

  const isCellSelected = (row: number, col: number) =>
    allRects.some(
      (r) => row >= r.r0 && row <= r.r1 && col >= r.c0 && col <= r.c1
    );

  const commitLiveRange = () => {
    if (liveRect) setRanges((prev) => [...prev, liveRect]);
  };

  const beginCellSelect = (row: number, col: number, e: React.MouseEvent) => {
    dragModeRef.current = "cell";
    draggingRef.current = true;
    if (e.ctrlKey || e.metaKey) {
      commitLiveRange();
      setLiveAnchor({ row, col });
      setLiveFocus({ row, col });
    } else if (e.shiftKey && liveAnchor) {
      setLiveFocus({ row, col });
    } else {
      setRanges([]);
      setLiveAnchor({ row, col });
      setLiveFocus({ row, col });
    }
  };
  const extendCellSelect = (row: number, col: number) => {
    if (draggingRef.current && dragModeRef.current === "cell")
      setLiveFocus({ row, col });
  };

  const beginRowSelect = (row: number, e: React.MouseEvent) => {
    dragModeRef.current = "row";
    draggingRef.current = true;
    if (e.ctrlKey || e.metaKey) {
      commitLiveRange();
      setLiveAnchor({ row, col: 0 });
      setLiveFocus({ row, col: lastCol });
    } else if (e.shiftKey && liveAnchor) {
      setLiveAnchor({ row: liveAnchor.row, col: 0 });
      setLiveFocus({ row, col: lastCol });
    } else {
      setRanges([]);
      setLiveAnchor({ row, col: 0 });
      setLiveFocus({ row, col: lastCol });
    }
  };
  const extendRowSelect = (row: number) => {
    if (draggingRef.current && dragModeRef.current === "row")
      setLiveFocus({ row, col: lastCol });
  };

  const beginColSelect = (col: number, e: React.MouseEvent) => {
    if (!visible.length) return;
    dragModeRef.current = "col";
    draggingRef.current = true;
    const lastRow = visible.length - 1;
    if (e.ctrlKey || e.metaKey) {
      commitLiveRange();
      setLiveAnchor({ row: 0, col });
      setLiveFocus({ row: lastRow, col });
    } else if (e.shiftKey && liveAnchor) {
      setLiveAnchor({ row: 0, col: liveAnchor.col });
      setLiveFocus({ row: lastRow, col });
    } else {
      setRanges([]);
      setLiveAnchor({ row: 0, col });
      setLiveFocus({ row: lastRow, col });
    }
  };
  const extendColSelect = (col: number) => {
    if (draggingRef.current && dragModeRef.current === "col")
      setLiveFocus({ row: visible.length - 1, col });
  };

  // Copy / paste go through the Clipboard API from a keydown listener (and
  // the Copy Selection button): clicking a cell to "select" it in the sheet
  // sense doesn't create a native text selection, so the browser's own
  // copy / paste events can't be relied on.
  const rectsToTsv = (rects: Rect[]) => {
    if (!rects.length) return "";
    const rowSet = new Set<number>();
    const colSet = new Set<number>();
    rects.forEach((r) => {
      for (let i = r.r0; i <= r.r1; i++) rowSet.add(i);
      for (let j = r.c0; j <= r.c1; j++) colSet.add(j);
    });
    const rowIdx = [...rowSet].sort((a, b) => a - b);
    const colIdx = [...colSet].sort((a, b) => a - b);
    const inSelection = (r: number, c: number) =>
      rects.some((x) => r >= x.r0 && r <= x.r1 && c >= x.c0 && c <= x.c1);
    return rowIdx
      .map((r) => {
        const row = visible[r];
        if (!row) return "";
        return colIdx
          .map((c) => (inSelection(r, c) ? GRID_COLS[c].getText(row) : ""))
          .join("\t");
      })
      .join("\n");
  };

  const copySelection = () => {
    if (!allRects.length) return;
    navigator.clipboard.writeText(rectsToTsv(allRects)).then(
      () => toast("Selection copied", "success"),
      () => toast("Copy failed - clipboard permission blocked", "error")
    );
  };

  const pasteAnchor = (): CellPos | null => {
    if (!allRects.length) return null;
    return {
      row: Math.min(...allRects.map((r) => r.r0)),
      col: Math.min(...allRects.map((r) => r.c0)),
    };
  };

  /**
   * Paste a block of tab / newline separated text with its top-left corner on
   * `anchor`. Rows that fall past the last shown row become new rows (saved
   * straight away when the pasted row has a name, otherwise kept as blank
   * rows until a name is typed).
   */
  const runPaste = async (
    text: string,
    anchor: CellPos,
    ids: string[],
    startRow: number
  ) => {
    const lines = text.replace(/\r/g, "").split("\n").filter(Boolean);
    let unreadable = 0;
    const parseLine = (line: string): Fields => {
      const f: Fields = {};
      line.split("\t").forEach((raw, i) => {
        const col = GRID_COLS[anchor.col + i];
        if (!col) return;
        const v = col.parse(raw.trim(), assignableUsers);
        if (v === null) unreadable += 1;
        else f[col.key] = v;
      });
      return f;
    };

    const byId = new Map(rows.map((r) => [r.id, r]));
    const edits = new Map<string, Fields>();
    const fresh: Fields[] = [];
    lines.forEach((line, ri) => {
      const f = parseLine(line);
      const id = ids[startRow + ri];
      if (id == null) {
        fresh.push(f);
        return;
      }
      const row = byId.get(id);
      if (!row) return;
      // A saved row can't lose its name (the server requires one).
      if (!row.pendingAt && !f.name) delete f.name;
      for (const k of Object.keys(f) as GridKey[]) {
        if (colText(row, k) === f[k]) delete f[k];
      }
      if (Object.keys(f).length) edits.set(id, f);
    });

    const namedNew = fresh.filter((f) => f.name).length;
    const showProgress = namedNew >= 5;
    if (showProgress) setPasteProgress({ done: 0, total: namedNew });

    const failedEdits = await applyEdits(edits);

    const appended: Row[] = [];
    let created = 0;
    let stopped = false;
    for (const f of fresh) {
      if (!f.name) {
        appended.push(blankRow("bottom", f));
        continue;
      }
      try {
        appended.push(await postRow(blankRow("bottom", f)));
        created += 1;
        if (showProgress) setPasteProgress({ done: created, total: namedNew });
      } catch (err) {
        stopped = true;
        toast(
          `Stopped after ${created} new row(s): ${
            err instanceof Error ? err.message : "could not add candidate"
          }`,
          "error"
        );
        break;
      }
    }
    if (appended.length) setRows((rs) => [...rs, ...appended]);
    setPasteProgress(null);

    if (stopped || failedEdits) return; // an error toast is already showing
    const unnamed = appended.length - created;
    let msg =
      appended.length > 0
        ? `Paste applied - ${appended.length} new row${appended.length > 1 ? "s" : ""} added`
        : "Paste applied";
    if (unnamed > 0) msg += ` (${unnamed} need a name before they are saved)`;
    if (unreadable > 0) {
      msg += `. ${unreadable} value${unreadable > 1 ? "s" : ""} could not be read and ${unreadable > 1 ? "were" : "was"} skipped`;
    }
    toast(msg, unreadable > 0 ? "info" : "success");
  };

  const applyPasteText = (text: string, anchor: CellPos) => {
    // A single value is applied to the selected cell too - unless the user
    // is typing in a text field, where the browser's own paste must win.
    const isSingle = !text.includes("\t") && !text.includes("\n");
    if (isSingle && (!text.trim() || isEditingText())) return false;
    const startRowItem = visible[anchor.row];
    if (!startRowItem) return false;
    const ids = visible.map((r) => r.id);
    const startRow = ids.indexOf(startRowItem.id);
    if (startRow < 0) return false;
    // One Ctrl+V reaches us twice when focus is inside the grid (the
    // keydown clipboard read and the native paste event). Apply it once.
    const now = nowMs();
    const last = lastPasteRef.current;
    if (last.text === text && now - last.at < 500) return true;
    lastPasteRef.current = { text, at: now };
    void runPaste(text, anchor, ids, startRow);
    return true;
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const text = e.clipboardData.getData("text");
    const anchor = pasteAnchor();
    if (!anchor) return;
    if (applyPasteText(text, anchor)) e.preventDefault();
  };

  /** Backspace / Delete: empty every editable cell in the selection. */
  const clearSelection = () => {
    if (!allRects.length) return;
    const edits = new Map<string, Fields>();
    let keptNames = false;
    for (const rect of allRects) {
      for (let r = rect.r0; r <= rect.r1; r++) {
        const row = visible[r];
        if (!row) continue;
        for (let c = rect.c0; c <= rect.c1; c++) {
          const col = GRID_COLS[c];
          if (!col) continue;
          if (col.key === "name" && !row.pendingAt) {
            keptNames = true; // saved rows must keep a name
            continue;
          }
          if (col.getText(row) === "") continue;
          edits.set(row.id, { ...edits.get(row.id), [col.key]: "" });
        }
      }
    }
    if (!edits.size) {
      if (keptNames) toast("Name can't be cleared - it is required", "info");
      return;
    }
    void applyEdits(edits).then((failed) => {
      if (!failed) {
        toast(
          keptNames
            ? "Selection cleared (names are required, so they were kept)"
            : "Selection cleared",
          "success"
        );
      }
    });
  };

  // Keyboard handling. These re-attach on every render (cheap) so they always
  // see the current selection and rows.
  useEffect(() => {
    // Focus in some other field on the page (search box, filters, ...) keeps
    // its own copy / paste / delete even when a sheet selection is still set.
    const inForeignField = () => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return false;
      const isField =
        el.isContentEditable ||
        el.tagName === "INPUT" ||
        el.tagName === "TEXTAREA" ||
        el.tagName === "SELECT";
      return isField && !scrollRef.current?.contains(el);
    };
    const typingWithSelection = () => {
      const el = document.activeElement as HTMLInputElement | null;
      if (!el || !("selectionStart" in el)) return false;
      try {
        return el.selectionStart !== el.selectionEnd;
      } catch {
        return false; // date / month inputs have no text selection
      }
    };

    const onCopyPaste = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      // A modal owns the clipboard while it is open.
      if (isModalOpen() || inForeignField()) return;
      const key = e.key.toLowerCase();
      if (key === "c") {
        if (!hasSelection) return;
        const single =
          allRects.length === 1 &&
          allRects[0].r0 === allRects[0].r1 &&
          allRects[0].c0 === allRects[0].c1;
        // Text selected inside one cell: let the browser copy just that.
        if (single && typingWithSelection()) return;
        if (!single) e.preventDefault();
        copySelection();
      } else if (key === "v") {
        const anchor = pasteAnchor();
        if (!anchor) return;
        navigator.clipboard
          .readText()
          .then((text) => applyPasteText(text, anchor))
          .catch(() => {
            // Clipboard read blocked - the native paste handler on the grid
            // still covers Ctrl+V while focused in a cell.
          });
      }
    };

    // Only when it is clearly meant for the sheet: focus is in one of the
    // grid's own cells, or nowhere editable (e.g. right after clicking a row
    // number / column heading). A single text cell being typed in keeps its
    // normal character-by-character Backspace.
    const onDelete = (e: KeyboardEvent) => {
      if (e.key !== "Backspace" && e.key !== "Delete") return;
      if (!hasSelection || isModalOpen() || inForeignField()) return;
      const active = document.activeElement as HTMLElement | null;
      const isGridTextInput =
        active instanceof HTMLInputElement &&
        active.classList.contains("sheet-cell");
      if (isGridTextInput) {
        const isSingleCell = allRects.every(
          (r) => r.r0 === r.r1 && r.c0 === r.c1
        );
        if (allRects.length <= 1 && isSingleCell) return;
      }
      e.preventDefault();
      clearSelection();
    };

    // Arrow keys move between cells, but only from inside a grid cell, and
    // Left/Right defer to normal caret movement until the caret is at the edge.
    const onArrows = (e: KeyboardEvent) => {
      if (
        e.key !== "ArrowUp" &&
        e.key !== "ArrowDown" &&
        e.key !== "ArrowLeft" &&
        e.key !== "ArrowRight"
      )
        return;
      const target = e.target as HTMLElement;
      if (!target.classList?.contains("sheet-cell")) return;
      const td = target.closest("td[data-row][data-col]") as HTMLElement | null;
      if (!td) return;
      const row = Number(td.dataset.row);
      const col = Number(td.dataset.col);
      if (Number.isNaN(row) || Number.isNaN(col)) return;

      if (
        target instanceof HTMLInputElement &&
        (e.key === "ArrowLeft" || e.key === "ArrowRight")
      ) {
        const atStart = target.selectionStart === 0 && target.selectionEnd === 0;
        const atEnd =
          target.selectionStart === target.value.length &&
          target.selectionEnd === target.value.length;
        if (e.key === "ArrowLeft" && !atStart) return;
        if (e.key === "ArrowRight" && !atEnd) return;
      }

      let newRow = row;
      let newCol = col;
      if (e.key === "ArrowUp") newRow -= 1;
      else if (e.key === "ArrowDown") newRow += 1;
      else if (e.key === "ArrowLeft") newCol -= 1;
      else newCol += 1;
      if (newRow < 0 || newRow >= visible.length) return;
      if (newCol < 0 || newCol >= GRID_COLS.length) return;

      const nextTd = scrollRef.current?.querySelector(
        `td[data-row="${newRow}"][data-col="${newCol}"]`
      ) as HTMLElement | null;
      const focusable = nextTd?.querySelector("input, select") as
        | HTMLInputElement
        | HTMLSelectElement
        | null;
      if (!focusable) return;

      e.preventDefault();
      focusable.focus();
      if (focusable instanceof HTMLInputElement && focusable.type === "text") {
        const pos = focusable.value.length;
        focusable.setSelectionRange(pos, pos);
      }
      setRanges([]);
      setLiveAnchor({ row: newRow, col: newCol });
      setLiveFocus({ row: newRow, col: newCol });
    };

    window.addEventListener("keydown", onCopyPaste);
    window.addEventListener("keydown", onDelete);
    window.addEventListener("keydown", onArrows);
    return () => {
      window.removeEventListener("keydown", onCopyPaste);
      window.removeEventListener("keydown", onDelete);
      window.removeEventListener("keydown", onArrows);
    };
  });

  const assigneeOptions = (current: string) => (
    <>
      <option value="">Not assigned</option>
      {/* Keep a previously assigned user visible even if they lost access. */}
      {current && !assignableUsers.includes(current) && (
        <option value={current}>{current}</option>
      )}
      {assignableUsers.map((u) => (
        <option key={u} value={u}>
          {u}
        </option>
      ))}
    </>
  );

  const setFilter = (key: keyof Filters, value: string) =>
    setFilters((f) => ({ ...f, [key]: value }));

  return (
    <div className={shellCls}>
      <FullscreenExitFab fullscreen={fullscreen} onExit={toggleFullscreen} />
      <div
        className={
          fullscreen
            ? "flex min-h-0 flex-1 flex-col px-2 sm:px-4"
            : "mx-auto w-full max-w-7xl"
        }
      >
        {!fullscreen && (
          <section className="mb-5 rounded-[var(--radius)] border border-border bg-card p-4 shadow-sm sm:p-5">
            <div className="text-[length:calc(10px*var(--ui-text-scale,1))] font-black uppercase tracking-wider text-primary sm:text-xs">
              Hand-off
            </div>
            <h2 className="mt-1 text-xl font-black text-foreground sm:text-2xl">
              Assigned Compliance
            </h2>
            <p className="mt-1 text-xs text-muted sm:text-sm">
              Add candidates here and assign them to compliance users. This list
              is separate from the CRM sheets — nothing here is tracked,
              followed up or counted anywhere else.
            </p>
          </section>
        )}

        {fullscreen && notice && (
          <div
            role="status"
            // Floats over the page like a toast, so it never moves the table.
            className={`pointer-events-none fixed left-1/2 top-4 z-[3500] w-max max-w-[min(90vw,560px)] -translate-x-1/2 rounded-[var(--radius)] border bg-card px-4 py-2.5 text-sm font-medium shadow-lg backdrop-blur ${
              notice.type === "error"
                ? "border-danger/40 text-danger"
                : "border-border text-foreground"
            }`}
          >
            {notice.msg}
          </div>
        )}

        {showAdd && (
          <section className="mb-4 shrink-0 rounded-[var(--radius)] border border-border bg-card p-4 shadow-sm sm:p-5">
            <h3 className="mb-3 text-sm font-semibold text-foreground">
              Add candidate
            </h3>
            <form
              onSubmit={add}
              className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
            >
              {fieldInputs(
                form,
                (patch) => setForm((f) => ({ ...f, ...patch })),
                inputCls
              ).map((f) => (
                <label
                  key={f.label}
                  className="flex flex-col gap-1 text-xs font-medium text-muted"
                >
                  {f.label}
                  {f.input}
                </label>
              ))}
              <label className="flex flex-col gap-1 text-xs font-medium text-muted">
                Assign to
                <select
                  value={formAssignee}
                  onChange={(e) => setFormAssignee(e.target.value)}
                  className={inputCls}
                >
                  {assigneeOptions(formAssignee)}
                </select>
              </label>
              <div className="flex items-end sm:col-span-2 lg:col-span-3 lg:justify-end">
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex h-10 w-full items-center justify-center rounded-[var(--radius)] bg-primary px-6 text-sm font-semibold text-black hover:opacity-90 disabled:opacity-60 lg:w-48"
                >
                  {busy ? "Saving…" : "Add"}
                </button>
              </div>
            </form>
          </section>
        )}

        <section
          className={`rounded-[var(--radius)] border border-border bg-card shadow-sm ${
            fullscreen ? "flex min-h-0 flex-1 flex-col" : ""
          }`}
        >
          <div className="shrink-0 border-b border-border px-4 py-3 sm:px-5">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-foreground">
                Candidates{" "}
                {loading ? "" : `(${savedVisible}/${savedTotal})`}
                {!loading && unassignedCount > 0 && (
                  <span className="ml-2 text-xs font-medium text-muted">
                    {unassignedCount} not assigned
                  </span>
                )}
              </h3>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search…"
                  className={`${inputCls} w-44 py-1.5 sm:w-60`}
                />
                <button
                  type="button"
                  className="rounded border border-border bg-secondary px-3 py-1.5 text-xs disabled:opacity-50"
                  disabled={!hasSelection}
                  onClick={copySelection}
                  title="Copy the selected cell range (or Ctrl/Cmd+C)"
                >
                  📄 Copy Selection
                </button>
                <button
                  type="button"
                  title="Add a blank row to the top - pastes anchored there will overwrite it and auto-create as many more rows as needed"
                  className="rounded border border-border bg-secondary px-3 py-1.5 text-xs"
                  onClick={() => addRow("top")}
                >
                  ➕ Add Row (Top)
                </button>
                <button
                  type="button"
                  title="Add a blank row to the bottom - pastes anchored there will overwrite it and auto-create as many more rows as needed"
                  className="rounded border border-border bg-secondary px-3 py-1.5 text-xs"
                  onClick={() => addRow("bottom")}
                >
                  ➕ Add Row (Bottom)
                </button>
                <ColumnsMenu />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => setShowAdd((v) => !v)}
                >
                  {showAdd ? "Hide form" : "+ Add candidate"}
                </button>
                <FullscreenButton
                  fullscreen={fullscreen}
                  onToggle={toggleFullscreen}
                />
              </div>
            </div>
            <div className="filters-bar filters-bar-embedded mt-3">
              <FilterGroup text="Assigned" icon={UserRound}>
                <select
                  value={filters.assigned}
                  onChange={(e) => setFilter("assigned", e.target.value)}
                >
                  <option value="">All</option>
                  <option value={UNASSIGNED}>Not assigned</option>
                  {options.assigned.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </FilterGroup>
              <FilterGroup text="Compliance Status" icon={CircleDot}>
                <select
                  value={filters.status}
                  onChange={(e) => setFilter("status", e.target.value)}
                >
                  <option value="">All</option>
                  {options.status.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </FilterGroup>
              <FilterGroup text="Floor" icon={Building2}>
                <select
                  value={filters.floor}
                  onChange={(e) => setFilter("floor", e.target.value)}
                >
                  <option value="">All</option>
                  {options.floor.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </FilterGroup>
              <FilterGroup text="Month" icon={CalendarDays}>
                <select
                  value={filters.month}
                  onChange={(e) => setFilter("month", e.target.value)}
                >
                  <option value="">All Months</option>
                  {options.month.map((v) => (
                    <option key={v} value={v}>
                      {fmtMonth(v)}
                    </option>
                  ))}
                </select>
              </FilterGroup>
              <FilterGroup text="Full Time / Contract" icon={Briefcase}>
                <select
                  value={filters.type}
                  onChange={(e) => setFilter("type", e.target.value)}
                >
                  <option value="">All</option>
                  {TYPES.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </FilterGroup>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={!filtersActive && !query}
                onClick={() => {
                  setFilters(noFilters);
                  setQuery("");
                }}
              >
                Clear Filters
              </button>
            </div>
          </div>

        {selected.size > 0 && (
          <div className="flex flex-col gap-2 border-b border-border bg-secondary/50 px-4 py-2.5 sm:flex-row sm:items-center sm:px-5">
            <span className="text-xs font-semibold text-foreground">
              {selected.size} selected
            </span>
            <select
              value={bulkTarget}
              onChange={(e) => setBulkTarget(e.target.value)}
              className={`${inputCls} sm:w-56`}
            >
              <option value="">Assign selected to…</option>
              <option value={UNASSIGNED}>Not assigned</option>
              {assignableUsers.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={busy || !bulkTarget}
              onClick={() => void bulk("assign")}
              className="rounded-md bg-primary px-3 py-2 text-xs font-semibold text-black disabled:opacity-60"
            >
              Assign
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void bulk("delete")}
              className="rounded-md border border-danger/30 px-3 py-2 text-xs font-medium text-danger hover:bg-danger/5 disabled:opacity-60"
            >
              Delete
            </button>
            <button
              type="button"
              onClick={() => setSelected(new Set())}
              className="text-xs font-medium text-muted hover:text-foreground sm:ml-auto"
            >
              Clear selection
            </button>
          </div>
        )}

        <div
          className={`data-table-container rounded-none border-0 ${
            fullscreen ? "min-h-0 flex-1" : ""
          }`}
        >
          <div
            ref={scrollRef}
            className={`table-scroll ${fullscreen ? "flex-1 max-h-none!" : ""}`}
          >
            <CrmTable minWidth="1180px" selectable onPaste={handlePaste}>
              <thead>
                <tr>
                  <th
                    className="w-10"
                    title="Row number - click (or drag) a number to select whole row(s)"
                  >
                    #
                  </th>
                  <th className="w-10">
                    <input
                      type="checkbox"
                      aria-label="Select all shown"
                      checked={allVisibleSelected}
                      onChange={toggleAllVisible}
                    />
                  </th>
                  {GRID_HEADS.map((label, ci) => (
                    <th
                      key={label}
                      className="cursor-pointer"
                      title="Click (or drag) to select whole column(s). Shift/Ctrl to extend."
                      onMouseDown={(e) => beginColSelect(ci, e)}
                      onMouseEnter={() => extendColSelect(ci)}
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {loading && (
                  <tr>
                    <td colSpan={11} className="empty-row">
                      Loading…
                    </td>
                  </tr>
                )}
                {!loading && visible.length === 0 && (
                  <tr>
                    <td colSpan={11} className="empty-row">
                      {rows.length === 0
                        ? "No candidates yet. Use “+ Add candidate”."
                        : "No candidates match this filter."}
                    </td>
                  </tr>
                )}
                {!loading &&
                  // The row handlers read refs only when a cell is edited
                  // (an event), never while rendering.
                  // eslint-disable-next-line react-hooks/refs
                  visible.map((r, rowIndex) => {
                    const save = (field: keyof Draft) => (v: string) =>
                      void updateField(r.id, field, v);
                    const amount =
                      r.offerAmount === null ? "" : String(r.offerAmount);
                    const sel = (col: number) =>
                      isCellSelected(rowIndex, col) ? "cell-selected" : "";
                    return (
                      <tr key={r.id}>
                        <td
                          className="cursor-pointer select-none text-center text-xs text-muted"
                          onMouseDown={(e) => beginRowSelect(rowIndex, e)}
                          onMouseEnter={() => extendRowSelect(rowIndex)}
                          title="Click (or drag) to select whole row(s). Shift/Ctrl to extend."
                        >
                          {rowIndex + 1}
                        </td>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`Select ${r.name || "blank row"}`}
                            checked={selected.has(r.id)}
                            onChange={() => toggleOne(r.id)}
                          />
                        </td>
                        <td
                          data-row={rowIndex}
                          data-col={0}
                          onMouseDown={(e) => beginCellSelect(rowIndex, 0, e)}
                          onMouseEnter={() => extendCellSelect(rowIndex, 0)}
                          className={`important-col ${sel(0)}`}
                        >
                          <CellInput
                            cellKey={`${r.id}-name-${resetTick}`}
                            value={r.name}
                            placeholder={r.pendingAt ? "Type a name to save" : undefined}
                            className="sheet-cell name-priority"
                            onCommit={save("name")}
                          />
                        </td>
                        <td
                          data-row={rowIndex}
                          data-col={1}
                          onMouseDown={(e) => beginCellSelect(rowIndex, 1, e)}
                          onMouseEnter={() => extendCellSelect(rowIndex, 1)}
                          className={sel(1)}
                        >
                          <CellInput
                            cellKey={`${r.id}-phone-${resetTick}`}
                            value={r.phoneNumber}
                            onCommit={save("phoneNumber")}
                          />
                        </td>
                        <td
                          data-row={rowIndex}
                          data-col={2}
                          onMouseDown={(e) => beginCellSelect(rowIndex, 2, e)}
                          onMouseEnter={() => extendCellSelect(rowIndex, 2)}
                          className={sel(2)}
                        >
                          <CellInput
                            cellKey={`${r.id}-status-${resetTick}`}
                            value={r.complianceStatus}
                            onCommit={save("complianceStatus")}
                          />
                        </td>
                        <td
                          data-row={rowIndex}
                          data-col={3}
                          onMouseDown={(e) => beginCellSelect(rowIndex, 3, e)}
                          onMouseEnter={() => extendCellSelect(rowIndex, 3)}
                          className={sel(3)}
                        >
                          <CellInput
                            cellKey={`${r.id}-floor-${resetTick}`}
                            value={r.floor}
                            onCommit={save("floor")}
                          />
                        </td>
                        <td
                          data-row={rowIndex}
                          data-col={4}
                          onMouseDown={(e) => beginCellSelect(rowIndex, 4, e)}
                          onMouseEnter={() => extendCellSelect(rowIndex, 4)}
                          className={sel(4)}
                        >
                          <CellInput
                            cellKey={`${r.id}-month-${resetTick}`}
                            value={r.month}
                            type="month"
                            commitOnChange
                            onCommit={save("month")}
                          />
                        </td>
                        <td
                          data-row={rowIndex}
                          data-col={5}
                          onMouseDown={(e) => beginCellSelect(rowIndex, 5, e)}
                          onMouseEnter={() => extendCellSelect(rowIndex, 5)}
                          className={sel(5)}
                        >
                          <CellInput
                            cellKey={`${r.id}-amount-${resetTick}`}
                            value={amount}
                            placeholder="0"
                            inputMode="decimal"
                            onCommit={save("offerAmount")}
                          />
                        </td>
                        <td
                          data-row={rowIndex}
                          data-col={6}
                          onMouseDown={(e) => beginCellSelect(rowIndex, 6, e)}
                          onMouseEnter={() => extendCellSelect(rowIndex, 6)}
                          className={sel(6)}
                        >
                          <select
                            className="sheet-cell"
                            value={r.employmentType}
                            onChange={(e) =>
                              void updateField(r.id, "employmentType", e.target.value)
                            }
                          >
                            <option value="">-</option>
                            {TYPES.map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td
                          data-row={rowIndex}
                          data-col={7}
                          onMouseDown={(e) => beginCellSelect(rowIndex, 7, e)}
                          onMouseEnter={() => extendCellSelect(rowIndex, 7)}
                          className={sel(7)}
                        >
                          <CellInput
                            cellKey={`${r.id}-start-${resetTick}`}
                            value={r.startDate}
                            type="date"
                            commitOnChange
                            onCommit={save("startDate")}
                          />
                        </td>
                        <td
                          data-row={rowIndex}
                          data-col={8}
                          onMouseDown={(e) => beginCellSelect(rowIndex, 8, e)}
                          onMouseEnter={() => extendCellSelect(rowIndex, 8)}
                          className={sel(8)}
                        >
                          <select
                            className="sheet-cell"
                            value={r.assignedTo}
                            onChange={(e) => void assignOne(r.id, e.target.value)}
                          >
                            {assigneeOptions(r.assignedTo)}
                          </select>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </CrmTable>
          </div>
        </div>
        </section>
      </div>
      <PasteProgressOverlay pasteProgress={pasteProgress} />
    </div>
  );
}
