import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  TransientReleaseRunOrderError,
  isTransientReleaseRunOrderError,
  requestGitHubJson,
} from "./release-run-order.mjs";

export const QUALIFICATION_WORKFLOW = ".github/workflows/ci.yml";
export const QUALIFICATION_CALLER_JOB = "Pre-publication Gates";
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

const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const COMMIT = /^[0-9a-f]{40}$/;
const SAFE_REF_NAME = /^[A-Za-z0-9._/-]+$/;
const RUN_URL = /^https:\/\/github\.com\/ferrum-edge\/ferrum-foundry\/actions\/runs\/([1-9]\d*)$/;
const IDENTITY_FIELDS = ["ci_evidence", "source_commit", "tested_commit", "run_attempt"];
const PER_PAGE = 100;
const MAX_PAGES = 10;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_TRANSIENT_RETRIES = 5;
const DEFAULT_RETRY_BASE_DELAY_MS = 2_000;
const DEFAULT_RETRY_MAX_DELAY_MS = 30_000;
const DEFAULT_RATE_LIMIT_FALLBACK_DELAY_MS = 60_000;
const DEFAULT_MAX_RATE_LIMIT_DELAY_MS = 900_000;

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

export function requiredReleaseGateJobNames(sha, refName, callerJobName = QUALIFICATION_CALLER_JOB) {
  if (typeof sha !== "string" || !COMMIT.test(sha)) {
    throw new Error("GITHUB_SHA must be a full 40-character lowercase commit SHA");
  }
  if (typeof refName !== "string" || !SAFE_REF_NAME.test(refName)) {
    throw new Error("GITHUB_REF_NAME must be a safe non-empty ref name");
  }
  if (typeof callerJobName !== "string" || callerJobName.length === 0) {
    throw new Error("callerJobName must be a non-empty string");
  }
  const prefix = `${callerJobName} / `;
  return [
    `${prefix}Qualification Source (${sha}; source ${sha}; base ${sha}; ref ${refName})`,
    ...QUALIFICATION_JOBS.map((job) => `${prefix}${job}`),
  ];
}

export function verifyReleaseGateJobs(
  payload,
  { runId, runAttempt, sha, refName, callerJobName = QUALIFICATION_CALLER_JOB },
) {
  if (!positiveInteger(runId)) {
    throw new Error("GITHUB_RUN_ID must be a positive safe integer");
  }
  if (!positiveInteger(runAttempt)) {
    throw new Error("GITHUB_RUN_ATTEMPT must be a positive safe integer");
  }
  const requiredNames = requiredReleaseGateJobNames(sha, refName, callerJobName);

  if (!payload || !Array.isArray(payload.jobs)) {
    throw new Error("GitHub Actions jobs response does not contain jobs");
  }
  if (!Number.isSafeInteger(payload.total_count) || payload.total_count < 0) {
    throw new Error("GitHub Actions jobs response is incomplete");
  }
  if (payload.total_count !== payload.jobs.length) {
    throw new TransientReleaseRunOrderError(
      "GitHub Actions jobs response is incomplete",
      "INCOMPLETE_RESPONSE",
    );
  }

  const seenIds = new Set();
  const byName = new Map();
  for (const job of payload.jobs) {
    if (!job || typeof job !== "object" || !positiveInteger(job.id) || typeof job.name !== "string") {
      throw new Error("GitHub Actions jobs response contains an invalid job entry");
    }
    if (seenIds.has(job.id)) {
      throw new TransientReleaseRunOrderError(
        "GitHub Actions jobs response contains duplicate job IDs",
        "INCOMPLETE_RESPONSE",
      );
    }
    seenIds.add(job.id);
    const list = byName.get(job.name) ?? [];
    list.push(job);
    byName.set(job.name, list);
  }

  const pendingJobs = [];
  const failures = [];
  for (const requiredName of requiredNames) {
    const matches = byName.get(requiredName) ?? [];
    if (matches.length === 0) {
      failures.push(`missing required qualification job: ${requiredName}`);
      continue;
    }
    if (matches.length > 1) {
      failures.push(`duplicate required qualification job (${matches.length} entries): ${requiredName}`);
      continue;
    }
    const [job] = matches;
    if (job.run_id !== runId || job.run_attempt !== runAttempt || job.head_sha !== sha) {
      failures.push(
        `qualification job identity mismatch for ${requiredName} `
        + `(run_id=${job.run_id}, run_attempt=${job.run_attempt}, head_sha=${job.head_sha})`,
      );
      continue;
    }
    if (job.status !== "completed" && job.conclusion === null) {
      pendingJobs.push(`${requiredName} (${job.status})`);
      continue;
    }
    if (job.status !== "completed" || job.conclusion !== "success") {
      failures.push(
        `required qualification job did not succeed: ${requiredName} `
        + `(status=${job.status}, conclusion=${job.conclusion})`,
      );
    }
  }

  if (failures.length > 0) {
    throw new Error([
      "Pre-publication qualification gates did not all succeed in this release run:",
      ...failures.map((failure) => `  ${failure}`),
    ].join("\n"));
  }
  if (pendingJobs.length > 0) {
    throw new TransientReleaseRunOrderError(
      `Required qualification jobs still settling in GitHub Actions API: ${pendingJobs.join(", ")}`,
      "JOB_PENDING",
    );
  }

  return {
    verified: true,
    runId,
    runAttempt,
    sha,
    refName,
    jobCount: requiredNames.length,
  };
}

export async function fetchCurrentRunJobs({
  repository,
  runId,
  runAttempt,
  token,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  now = () => Date.now(),
}) {
  if (!REPOSITORY_PATTERN.test(repository ?? "")) {
    throw new Error("GITHUB_REPOSITORY must be in owner/repo format");
  }
  if (!positiveInteger(runId)) {
    throw new Error("GITHUB_RUN_ID must be a positive safe integer");
  }
  if (!positiveInteger(runAttempt)) {
    throw new Error("GITHUB_RUN_ATTEMPT must be a positive safe integer");
  }
  if (typeof token !== "string" || token.length === 0) {
    throw new Error("GH_TOKEN is required");
  }

  const jobs = [];
  const seenIds = new Set();
  let expectedTotal = null;

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const url = `https://api.github.com/repos/${repository}/actions/runs/${runId}/attempts/${runAttempt}/jobs?per_page=${PER_PAGE}&page=${page}`;
    const body = await requestGitHubJson({ url, token, fetchImpl, timeoutMs, now });

    if (!body || !Array.isArray(body.jobs)) {
      throw new Error("GitHub Actions jobs response does not contain jobs");
    }
    if (!Number.isSafeInteger(body.total_count) || body.total_count < 0) {
      throw new Error("GitHub Actions jobs response is incomplete");
    }
    if (body.total_count > MAX_PAGES * PER_PAGE) {
      throw new Error("GitHub Actions returned more workflow jobs than supported");
    }
    if (body.jobs.length > PER_PAGE) {
      throw new TransientReleaseRunOrderError(
        "GitHub Actions jobs response is incomplete",
        "INCOMPLETE_RESPONSE",
      );
    }
    if (expectedTotal === null) {
      expectedTotal = body.total_count;
    } else if (body.total_count !== expectedTotal) {
      throw new TransientReleaseRunOrderError(
        "GitHub Actions jobs response is incomplete",
        "INCOMPLETE_RESPONSE",
      );
    }

    for (const job of body.jobs) {
      if (!job || typeof job !== "object" || !positiveInteger(job.id) || typeof job.name !== "string") {
        throw new Error("GitHub Actions jobs response contains an invalid job entry");
      }
      if (seenIds.has(job.id)) {
        throw new TransientReleaseRunOrderError(
          "GitHub Actions jobs response is incomplete",
          "INCOMPLETE_RESPONSE",
        );
      }
      seenIds.add(job.id);
      jobs.push(job);
    }

    if (jobs.length >= expectedTotal) break;
    if (body.jobs.length < PER_PAGE) {
      throw new TransientReleaseRunOrderError(
        "GitHub Actions jobs response is incomplete",
        "INCOMPLETE_RESPONSE",
      );
    }
  }

  if (expectedTotal === null || jobs.length !== expectedTotal) {
    throw new TransientReleaseRunOrderError(
      "GitHub Actions jobs response is incomplete",
      "INCOMPLETE_RESPONSE",
    );
  }
  return { total_count: expectedTotal, jobs };
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function verifyCurrentRunGates({
  readJobs,
  runId,
  runAttempt,
  sha,
  refName,
  callerJobName = QUALIFICATION_CALLER_JOB,
  maxTransientRetries = DEFAULT_MAX_TRANSIENT_RETRIES,
  retryBaseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS,
  retryMaxDelayMs = DEFAULT_RETRY_MAX_DELAY_MS,
  rateLimitFallbackDelayMs = DEFAULT_RATE_LIMIT_FALLBACK_DELAY_MS,
  maxRateLimitDelayMs = DEFAULT_MAX_RATE_LIMIT_DELAY_MS,
  sleep = defaultSleep,
  log = (message) => console.log(message),
}) {
  if (!Number.isSafeInteger(maxTransientRetries) || maxTransientRetries < 0) {
    throw new Error("maxTransientRetries must be a non-negative safe integer");
  }

  for (let transientAttempt = 0; ; transientAttempt += 1) {
    try {
      const payload = await readJobs();
      return verifyReleaseGateJobs(payload, {
        runId,
        runAttempt,
        sha,
        refName,
        callerJobName,
      });
    } catch (error) {
      if (!isTransientReleaseRunOrderError(error) || transientAttempt >= maxTransientRetries) {
        throw error;
      }
      const backoffMs = Math.min(retryBaseDelayMs * (2 ** transientAttempt), retryMaxDelayMs);
      let delayMs = backoffMs;
      if (error.retryAfterMs !== null) {
        if (!Number.isFinite(error.retryAfterMs) || error.retryAfterMs < 0) {
          throw new Error("GitHub Actions API returned an invalid retry delay", { cause: error });
        }
        if (error.retryAfterMs > maxRateLimitDelayMs) {
          throw new Error("GitHub Actions API retry deadline exceeds maximum wait budget", { cause: error });
        }
        delayMs = Math.max(backoffMs, error.retryAfterMs);
      } else if (error.code === "RATE_LIMITED") {
        const fallbackMs = Math.min(
          rateLimitFallbackDelayMs * (2 ** transientAttempt),
          maxRateLimitDelayMs,
        );
        delayMs = Math.max(backoffMs, fallbackMs);
      }
      log(
        `Transient qualification gate check error (${error.message}); `
        + `retrying in ${delayMs}ms (retry ${transientAttempt + 1}/${maxTransientRetries})`,
      );
      await sleep(delayMs);
    }
  }
}

async function main(command = process.argv[2]) {
  if (command !== "verify-current-run") {
    throw new Error("usage: hosted-qualification.mjs verify-current-run");
  }
  const refName = process.env.GITHUB_REF_NAME ?? "";
  const releaseTag = process.env.RELEASE_TAG ?? "";
  if (!releaseTag || releaseTag !== refName) {
    throw new Error(`RELEASE_TAG (${releaseTag}) does not match GITHUB_REF_NAME (${refName})`);
  }
  const runId = Number(process.env.GITHUB_RUN_ID);
  const runAttempt = Number(process.env.GITHUB_RUN_ATTEMPT);
  const sha = process.env.GITHUB_SHA ?? "";
  const result = await verifyCurrentRunGates({
    readJobs: () => fetchCurrentRunJobs({
      repository: process.env.GITHUB_REPOSITORY,
      runId,
      runAttempt,
      token: process.env.GH_TOKEN,
    }),
    runId,
    runAttempt,
    sha,
    refName,
  });
  console.log(JSON.stringify(result));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Qualification gate verification failed");
    process.exitCode = 1;
  });
}
