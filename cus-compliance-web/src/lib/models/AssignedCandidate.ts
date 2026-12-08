import { Schema, models, model } from "mongoose";

/**
 * Plain "to be assigned" candidate for the Assigned Compliance page.
 *
 * Deliberately separate from the CRM `Candidate` model: no PO, installments,
 * follow-ups or automations, and nothing else in the CRM reads or writes this
 * collection. It only records the hand-off details and who it went to.
 */
const AssignedCandidateSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    /** "Number" column. */
    phoneNumber: { type: String, default: "", trim: true, maxlength: 40 },
    complianceStatus: { type: String, default: "", trim: true, maxlength: 60 },
    floor: { type: String, default: "", trim: true, maxlength: 60 },
    /** YYYY-MM, or "" when not set. */
    month: { type: String, default: "" },
    /** null = not set. */
    offerAmount: { type: Number, default: null, min: 0 },
    /** "Full Time" | "Contract" | "" (not set). */
    employmentType: {
      type: String,
      enum: ["", "Full Time", "Contract"],
      default: "",
    },
    /** YYYY-MM-DD, or "" when not set. */
    startDate: { type: String, default: "" },
    /** Compliance user's display name. Empty string = not assigned yet. */
    assignedTo: { type: String, default: "", trim: true, maxlength: 120 },
    createdBy: { type: String, default: "" },
    updatedBy: { type: String, default: "" },
  },
  {
    timestamps: true,
    versionKey: false,
    collection: "assigned_candidates",
  }
);

export const AssignedCandidateModel =
  models.AssignedCandidate || model("AssignedCandidate", AssignedCandidateSchema);
