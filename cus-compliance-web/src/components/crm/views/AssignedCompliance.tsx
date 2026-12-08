"use client";

import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Building2, CalendarDays, CircleDot, Briefcase, UserRound } from "lucide-react";
import { useCrm } from "../CrmProvider";
import { FilterGroup } from "../FiltersBar";
import {
  CrmTable,
  FullscreenButton,
  FullscreenExitFab,
  useFullscreen,
} from "../shared";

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
        setRows(data.candidates || []);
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
    () => rows.filter((r) => !r.assignedTo).length,
    [rows]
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

  /** Save one cell. The row is replaced with what the server stored. */
  const updateField = async (id: string, field: keyof Draft, value: string) => {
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
    const ids = [...selected];
    if (!ids.length) return;
    if (
      action === "delete" &&
      !window.confirm(`Remove ${ids.length} selected candidate(s) from this list?`)
    ) {
      return;
    }
    if (action === "assign" && !bulkTarget) {
      toast("Pick a compliance user first", "info");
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
          ? `${data.count} removed`
          : bulkTarget === UNASSIGNED
            ? `${ids.length} unassigned`
            : `${ids.length} assigned to ${bulkTarget}`,
        "success"
      );
      reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Bulk action failed", "error");
    } finally {
      setBusy(false);
    }
  };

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
            className={`mb-2 shrink-0 rounded-[var(--radius)] border px-3 py-2 text-xs font-medium ${
              notice.type === "error"
                ? "border-danger/30 bg-danger/10 text-danger"
                : "border-border bg-card text-foreground"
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
                {loading ? "" : `(${visible.length}/${rows.length})`}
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
            className={`table-scroll ${fullscreen ? "flex-1 max-h-none!" : ""}`}
          >
            <CrmTable minWidth="1180px">
              <thead>
                <tr>
                  <th className="w-10">
                    <input
                      type="checkbox"
                      aria-label="Select all shown"
                      checked={allVisibleSelected}
                      onChange={toggleAllVisible}
                    />
                  </th>
                  <th>Name</th>
                  <th>Number</th>
                  <th>Compliance Status</th>
                  <th>Floor</th>
                  <th>Month</th>
                  <th>Offer Amount</th>
                  <th>Full Time / Contract</th>
                  <th>Start Date</th>
                  <th>Assigned to</th>
                </tr>
              </thead>
              <tbody>
                {loading && (
                  <tr>
                    <td colSpan={10} className="empty-row">
                      Loading…
                    </td>
                  </tr>
                )}
                {!loading && visible.length === 0 && (
                  <tr>
                    <td colSpan={10} className="empty-row">
                      {rows.length === 0
                        ? "No candidates yet. Use “+ Add candidate”."
                        : "No candidates match this filter."}
                    </td>
                  </tr>
                )}
                {!loading &&
                  visible.map((r) => {
                    const save = (field: keyof Draft) => (v: string) =>
                      void updateField(r.id, field, v);
                    const amount =
                      r.offerAmount === null ? "" : String(r.offerAmount);
                    return (
                      <tr key={r.id}>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`Select ${r.name}`}
                            checked={selected.has(r.id)}
                            onChange={() => toggleOne(r.id)}
                          />
                        </td>
                        <td className="important-col">
                          <CellInput
                            cellKey={`${r.id}-name-${resetTick}`}
                            value={r.name}
                            className="sheet-cell name-priority"
                            onCommit={save("name")}
                          />
                        </td>
                        <td>
                          <CellInput
                            cellKey={`${r.id}-phone-${resetTick}`}
                            value={r.phoneNumber}
                            onCommit={save("phoneNumber")}
                          />
                        </td>
                        <td>
                          <CellInput
                            cellKey={`${r.id}-status-${resetTick}`}
                            value={r.complianceStatus}
                            onCommit={save("complianceStatus")}
                          />
                        </td>
                        <td>
                          <CellInput
                            cellKey={`${r.id}-floor-${resetTick}`}
                            value={r.floor}
                            onCommit={save("floor")}
                          />
                        </td>
                        <td>
                          <CellInput
                            cellKey={`${r.id}-month-${resetTick}`}
                            value={r.month}
                            type="month"
                            commitOnChange
                            onCommit={save("month")}
                          />
                        </td>
                        <td>
                          <CellInput
                            cellKey={`${r.id}-amount-${resetTick}`}
                            value={amount}
                            placeholder="0"
                            inputMode="decimal"
                            onCommit={save("offerAmount")}
                          />
                        </td>
                        <td>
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
                        <td>
                          <CellInput
                            cellKey={`${r.id}-start-${resetTick}`}
                            value={r.startDate}
                            type="date"
                            commitOnChange
                            onCommit={save("startDate")}
                          />
                        </td>
                        <td>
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
    </div>
  );
}
