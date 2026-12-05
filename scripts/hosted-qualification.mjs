export const QUALIFICATION_WORKFLOW = ".github/workflows/ci.yml";
export const QUALIFICATION_JOBS = [
  "Quality Gate (Node 22)",
  "Quality Gate (Node 24)",
  "Pinned Gateway Contract",
  "Deployment Starter",
  "Starter Production Profile",
  "Critical Journeys",
  "Critical Journeys (firefox)",
  "Critical Journeys (webkit)",
  "Gateway Modes (file)",
  "Gateway Modes (cp-dp)",
  "Gateway Modes (mesh)",
  "Gateway Modes (postgres)",
  "Gateway Modes (mysql)",
  "Gateway Modes (mongodb)",
  "Container Gate (linux/amd64)",
  "Container Gate (linux/arm64)",
];

const COMMIT = /^[0-9a-f]{40}$/;
const RUN_URL = /^https:\/\/github\.com\/ferrum-edge\/ferrum-foundry\/actions\/runs\/([1-9]\d*)$/;
const IDENTITY_FIELDS = ["ci_evidence", "source_commit", "tested_commit", "run_attempt"];

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

export function qualificationErrors(qualification) {
  const errors = [];
  if (!["pending", "qualified"].includes(qualification?.status)) {
    return ['qualification.status must be "pending" or "qualified"'];
  }
  if (Object.keys(qualification).some((field) => !["status", ...IDENTITY_FIELDS].includes(field))) {
    errors.push("qualification may contain only status and the four hosted evidence fields");
  }
  if (qualification.status === "pending") {
    for (const field of IDENTITY_FIELDS) {
      if (qualification[field] !== null) errors.push(`pending qualification.${field} must be null`);
    }
    return errors;
  }
  const runId = typeof qualification.ci_evidence === "string"
    ? Number(RUN_URL.exec(qualification.ci_evidence)?.[1])
    : Number.NaN;
  if (!positiveInteger(runId)) {
    errors.push("qualification.ci_evidence must name the hosted qualification run");
  }
  for (const field of ["source_commit", "tested_commit"]) {
    if (typeof qualification[field] !== "string" || !COMMIT.test(qualification[field])) {
      errors.push(`qualification.${field} must be a full commit SHA`);
    }
  }
  if (!positiveInteger(qualification.run_attempt)) {
    errors.push("qualification.run_attempt must be a positive safe integer");
  }
  return errors;
}
