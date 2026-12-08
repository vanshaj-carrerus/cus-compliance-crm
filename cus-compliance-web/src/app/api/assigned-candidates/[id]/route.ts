import { connectDB } from "@/lib/mongodb";
import { AssignedCandidateModel } from "@/lib/models/AssignedCandidate";
import { corsPreflightResponse, jsonWithCors } from "@/lib/cors";
import {
  NAME_MAX,
  cleanText,
  isObjectId,
  listAssigneeNames,
  parseAssignedFields,
  publicAssigned,
  requireAssignedAccess,
  type AssignedCandidateLean,
} from "@/lib/assigned-candidates";

export const dynamic = "force-dynamic";

type RouteCtx = { params: Promise<{ id: string }> };

export async function OPTIONS(request: Request) {
  return corsPreflightResponse(request);
}

/** Edit details and/or (re)assign. `assignedTo: ""` un-assigns. */
export async function PATCH(request: Request, ctx: RouteCtx) {
  try {
    const auth = await requireAssignedAccess(request);
    if ("error" in auth) {
      return jsonWithCors(request, { error: auth.error }, { status: auth.status });
    }
    const { id } = await ctx.params;
    if (!isObjectId(id)) {
      return jsonWithCors(request, { error: "Candidate not found" }, { status: 404 });
    }
    const body = (await request.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;

    const parsed = parseAssignedFields(body);
    if ("error" in parsed) {
      return jsonWithCors(request, { error: parsed.error }, { status: 400 });
    }
    const update: Record<string, unknown> = {
      ...parsed.fields,
      updatedBy: auth.user.name,
    };

    await connectDB();
    if (body.assignedTo !== undefined) {
      const assignedTo = cleanText(body.assignedTo, NAME_MAX);
      if (assignedTo && !(await listAssigneeNames()).includes(assignedTo)) {
        return jsonWithCors(
          request,
          { error: "Unknown compliance user" },
          { status: 400 }
        );
      }
      update.assignedTo = assignedTo;
    }

    const doc = (await AssignedCandidateModel.findByIdAndUpdate(id, update, {
      new: true,
    }).lean()) as AssignedCandidateLean | null;
    if (!doc) {
      return jsonWithCors(request, { error: "Candidate not found" }, { status: 404 });
    }
    return jsonWithCors(request, { candidate: publicAssigned(doc) });
  } catch (e) {
    console.error("assigned-candidates PATCH error:", e);
    return jsonWithCors(
      request,
      { error: "Failed to update candidate" },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request, ctx: RouteCtx) {
  try {
    const auth = await requireAssignedAccess(request);
    if ("error" in auth) {
      return jsonWithCors(request, { error: auth.error }, { status: auth.status });
    }
    const { id } = await ctx.params;
    if (!isObjectId(id)) {
      return jsonWithCors(request, { ok: true });
    }
    await connectDB();
    await AssignedCandidateModel.findByIdAndDelete(id);
    return jsonWithCors(request, { ok: true });
  } catch (e) {
    console.error("assigned-candidates DELETE error:", e);
    return jsonWithCors(
      request,
      { error: "Failed to delete candidate" },
      { status: 500 }
    );
  }
}
