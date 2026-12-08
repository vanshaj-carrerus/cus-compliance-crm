import mongoose from "mongoose";
import { User } from "@/lib/models/User";
import { canAccessCrm, normalizeRole } from "@/lib/roles";
import { canAccessFeature } from "@/lib/features";
import { requireCrmAccess } from "@/lib/session-user";

export const ASSIGNED_LIMIT = 2000;
export const NAME_MAX = 120;
export const PHONE_MAX = 40;
export const STATUS_MAX = 60;
export const FLOOR_MAX = 60;

export const EMPLOYMENT_TYPES = ["Full Time", "Contract"] as const;
export type EmploymentType = "" | (typeof EMPLOYMENT_TYPES)[number];

export type AssignedCandidateLean = {
  _id: unknown;
  name?: string;
  phoneNumber?: string;
  complianceStatus?: string;
  floor?: string;
  month?: string;
  offerAmount?: number | null;
  employmentType?: string;
  startDate?: string;
  assignedTo?: string;
  createdBy?: string;
  updatedBy?: string;
  createdAt?: Date;
  updatedAt?: Date;
};

export function publicAssigned(doc: AssignedCandidateLean) {
  return {
    id: String(doc._id),
    name: doc.name || "",
    phoneNumber: doc.phoneNumber || "",
    complianceStatus: doc.complianceStatus || "",
    floor: doc.floor || "",
    month: doc.month || "",
    offerAmount: typeof doc.offerAmount === "number" ? doc.offerAmount : null,
    employmentType: doc.employmentType || "",
    startDate: doc.startDate || "",
    assignedTo: doc.assignedTo || "",
    createdBy: doc.createdBy || "",
    updatedBy: doc.updatedBy || "",
    createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : null,
    updatedAt: doc.updatedAt ? new Date(doc.updatedAt).toISOString() : null,
  };
}

/** Signed in, has CRM access, and the `assigned` page enabled for them. */
export async function requireAssignedAccess(req: Request) {
  const auth = await requireCrmAccess(req);
  if ("error" in auth) return auth;
  if (!canAccessFeature(auth.user.features, "assigned")) {
    return { error: "Forbidden" as const, status: 403 as const };
  }
  return auth;
}

/** Same display-name rule the CRM uses for "Assigned To" dropdowns. */
export async function listAssigneeNames(): Promise<string[]> {
  const users = await User.find().lean();
  const names = users
    .filter((u) => canAccessCrm(normalizeRole(u.role)))
    .map((u) => u.name?.trim() || u.email.split("@")[0])
    .filter(Boolean);
  return [...new Set(names)];
}

export function cleanText(value: unknown, max: number): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export function isObjectId(id: string) {
  return mongoose.isValidObjectId(id);
}

export type AssignedFields = {
  name?: string;
  phoneNumber?: string;
  complianceStatus?: string;
  floor?: string;
  month?: string;
  offerAmount?: number | null;
  employmentType?: EmploymentType;
  startDate?: string;
};

/**
 * Validate the user-editable fields. Only keys present in `body` are returned,
 * so PATCH can send a partial update. `name` is required whenever it is sent.
 */
export function parseAssignedFields(
  body: Record<string, unknown>
): { fields: AssignedFields } | { error: string } {
  const f: AssignedFields = {};

  if (body.name !== undefined) {
    const name = cleanText(body.name, NAME_MAX);
    if (!name) return { error: "Name is required" };
    f.name = name;
  }
  if (body.phoneNumber !== undefined) {
    f.phoneNumber = cleanText(body.phoneNumber, PHONE_MAX);
  }
  if (body.complianceStatus !== undefined) {
    f.complianceStatus = cleanText(body.complianceStatus, STATUS_MAX);
  }
  if (body.floor !== undefined) {
    f.floor = cleanText(body.floor, FLOOR_MAX);
  }
  if (body.month !== undefined) {
    const month = String(body.month ?? "").trim();
    if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      return { error: "Month must look like 2026-12" };
    }
    f.month = month;
  }
  if (body.offerAmount !== undefined) {
    const raw = body.offerAmount;
    if (raw === null || String(raw).trim() === "") {
      f.offerAmount = null;
    } else {
      const n = Number(String(raw).replace(/,/g, ""));
      if (!Number.isFinite(n) || n < 0) {
        return { error: "Offer amount must be a positive number" };
      }
      f.offerAmount = n;
    }
  }
  if (body.employmentType !== undefined) {
    const t = String(body.employmentType ?? "").trim();
    if (t && !(EMPLOYMENT_TYPES as readonly string[]).includes(t)) {
      return { error: "Type must be Full Time or Contract" };
    }
    f.employmentType = t as EmploymentType;
  }
  if (body.startDate !== undefined) {
    const d = String(body.startDate ?? "").trim();
    if (d) {
      const ok =
        /^\d{4}-\d{2}-\d{2}$/.test(d) &&
        !Number.isNaN(new Date(d + "T00:00:00").getTime());
      if (!ok) return { error: "Start date must look like 2026-12-31" };
    }
    f.startDate = d;
  }
  return { fields: f };
}
