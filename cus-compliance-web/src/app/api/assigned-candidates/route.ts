import { connectDB } from "@/lib/mongodb";
import { AssignedCandidateModel } from "@/lib/models/AssignedCandidate";
import { corsPreflightResponse, jsonWithCors } from "@/lib/cors";
import {
  ASSIGNED_LIMIT,
  NAME_MAX,
  cleanText,
  listAssigneeNames,
  parseAssignedFields,
  publicAssigned,
  requireAssignedAccess,
  type AssignedCandidateLean,
} from "@/lib/assigned-candidates";

export const dynamic = "force-dynamic";

export async function OPTIONS(request: Request) {
  return corsPreflightResponse(request);
}

/** List everything on the Assigned Compliance page (newest first). */
export async function GET(request: Request) {
  try {
    const auth = await requireAssignedAccess(request);
    if ("error" in auth) {
      return jsonWithCors(request, { error: auth.error }, { status: auth.status });
    }
    await connectDB();
    const docs = (await AssignedCandidateModel.find({})
      .sort({ createdAt: -1 })
      .limit(ASSIGNED_LIMIT)
      .lean()) as AssignedCandidateLean[];
    return jsonWithCors(request, { candidates: docs.map(publicAssigned) });
  } catch (e) {
    console.error("assigned-candidates GET error:", e);
    return jsonWithCors(
      request,
      { error: "Failed to load assigned candidates" },
      { status: 500 }
    );
  }
}

/** Add one candidate to be assigned. */
export async function POST(request: Request) {
  try {
    const auth = await requireAssignedAccess(request);
    if ("error" in auth) {
      return jsonWithCors(request, { error: auth.error }, { status: auth.status });
    }
    const body = (await request.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;

    const parsed = parseAssignedFields(body);
    if ("error" in parsed) {
      return jsonWithCors(request, { error: parsed.error }, { status: 400 });
    }
    if (!parsed.fields.name) {
      return jsonWithCors(request, { error: "Name is required" }, { status: 400 });
    }
    const assignedTo = cleanText(body.assignedTo, NAME_MAX);

    await connectDB();
    if (assignedTo && !(await listAssigneeNames()).includes(assignedTo)) {
      return jsonWithCors(
        request,
        { error: "Unknown compliance user" },
        { status: 400 }
      );
    }
    if ((await AssignedCandidateModel.countDocuments({})) >= ASSIGNED_LIMIT) {
      return jsonWithCors(
        request,
        { error: `List is full (max ${ASSIGNED_LIMIT}). Remove some first.` },
        { status: 400 }
      );
    }

    const doc = await AssignedCandidateModel.create({
      ...parsed.fields,
      assignedTo,
      createdBy: auth.user.name,
      updatedBy: auth.user.name,
    });
    return jsonWithCors(request, {
      candidate: publicAssigned(doc.toObject() as AssignedCandidateLean),
    });
  } catch (e) {
    console.error("assigned-candidates POST error:", e);
    return jsonWithCors(
      request,
      { error: "Failed to add candidate" },
      { status: 500 }
    );
  }
}
