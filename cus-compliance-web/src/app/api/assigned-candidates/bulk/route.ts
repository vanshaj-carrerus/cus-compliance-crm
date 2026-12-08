import { connectDB } from "@/lib/mongodb";
import { AssignedCandidateModel } from "@/lib/models/AssignedCandidate";
import { corsPreflightResponse, jsonWithCors } from "@/lib/cors";
import {
  ASSIGNED_LIMIT,
  NAME_MAX,
  cleanText,
  isObjectId,
  listAssigneeNames,
  requireAssignedAccess,
} from "@/lib/assigned-candidates";

export const dynamic = "force-dynamic";

export async function OPTIONS(request: Request) {
  return corsPreflightResponse(request);
}

/**
 * Bulk actions on the selected rows:
 *   { action: "assign", ids: [...], assignedTo: "Name" | "" }
 *   { action: "delete", ids: [...] }
 */
export async function POST(request: Request) {
  try {
    const auth = await requireAssignedAccess(request);
    if ("error" in auth) {
      return jsonWithCors(request, { error: auth.error }, { status: auth.status });
    }
    const body = (await request.json().catch(() => ({}))) as {
      action?: unknown;
      ids?: unknown;
      assignedTo?: unknown;
    };

    const ids = (Array.isArray(body.ids) ? body.ids : [])
      .map((v) => String(v))
      .filter(isObjectId)
      .slice(0, ASSIGNED_LIMIT);
    if (!ids.length) {
      return jsonWithCors(request, { error: "Nothing selected" }, { status: 400 });
    }

    await connectDB();

    if (body.action === "delete") {
      const res = await AssignedCandidateModel.deleteMany({ _id: { $in: ids } });
      return jsonWithCors(request, { ok: true, count: res.deletedCount ?? 0 });
    }

    if (body.action === "assign") {
      const assignedTo = cleanText(body.assignedTo, NAME_MAX);
      if (assignedTo && !(await listAssigneeNames()).includes(assignedTo)) {
        return jsonWithCors(
          request,
          { error: "Unknown compliance user" },
          { status: 400 }
        );
      }
      const res = await AssignedCandidateModel.updateMany(
        { _id: { $in: ids } },
        { $set: { assignedTo, updatedBy: auth.user.name } }
      );
      return jsonWithCors(request, { ok: true, count: res.modifiedCount ?? 0 });
    }

    return jsonWithCors(request, { error: "Unknown action" }, { status: 400 });
  } catch (e) {
    console.error("assigned-candidates bulk error:", e);
    return jsonWithCors(
      request,
      { error: "Bulk action failed" },
      { status: 500 }
    );
  }
}
