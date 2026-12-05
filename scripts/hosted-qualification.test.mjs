import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  QUALIFICATION_JOBS,
  QUALIFICATION_WORKFLOW,
  qualificationErrors,
} from "./hosted-qualification.mjs";

const LEADING_SPACES_PATTERN = /^ */;
const WORKFLOW_CALL_PATTERN = /^ {2}workflow_call:$/m;
const ANY_IF_OR_CONTINUE_PATTERN = /(?:^|[\s,{]|-\s+)['"]?(?:if|continue-on-error)['"]?\s*:/m;
const ANY_CONTINUE_ON_ERROR_PATTERN = /(?:^|[\s,{]|-\s+)['"]?continue-on-error['"]?\s*:/m;
const STEP_IF_LINE_PATTERN = /^\s*(?:-\s+)?['"]?if['"]?\s*:(.*)$/;
const ALLOWED_STEP_IF_PATTERNS = [
  /^failure\(\)$/,
  /^always\(\)$/,
  /^\$\{\{\s*always\(\)\s*&&\s*steps\.[a-z0-9_-]+\.outcome\s*(?:==|!=)\s*'(?:success|skipped)'\s*\}\}$/,
  /^\$\{\{\s*!cancelled\(\)\s*&&\s*steps\.up\.outcome\s*==\s*'success'(?:\s*&&\s*(?:matrix\.mode\s*==\s*'[a-z-]+'|\(matrix\.mode\s*==\s*'[a-z-]+'(?:\s*\|\|\s*matrix\.mode\s*==\s*'[a-z-]+')*\)))?\s*\}\}$/,
];
const MATRIX_EXCLUDE_PATTERN = /(?:^|[\s,{])['"]?exclude['"]?\s*:/m;
const BLOCK_SCALAR_HEADER_PATTERN = /^(\s*(?:-\s+)?)['"]?[A-Za-z0-9_-]+['"]?\s*:\s*[|>](?:[+-]?\d?|\d[+-]?)\s*(?:#.*)?$/;
const INLINE_RUN_STEP_PATTERN = /^\s*(?:-\s+)?['"]?run['"]?\s*:/;
const GH_EXPRESSION_PATTERN = /\$\{\{[\s\S]*?\}\}/g;
const NODE_MATRIX_PATTERN = /^\s+- ['"]?node['"]?\s*:\s*(\S+)$/gm;
const PLATFORM_MATRIX_PATTERN = /^\s+- ['"]?platform['"]?\s*:\s*(\S+)$/gm;
const MODE_MATRIX_PATTERN = /^\s+['"]?mode['"]?\s*:\s*\[([^\]]+)\]$/m;
const BROWSER_MATRIX_PATTERN = /^\s+['"]?browser['"]?\s*:\s*\[([^\]]+)\]$/m;
const LIST_SEPARATOR_PATTERN = /,\s*/;
const YAML_JOB_ID_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const YAML_KEY_LINE_PATTERN = /^(\s*)(['"]?)([A-Za-z0-9_-]+)\2\s*:(.*)$/;
const YAML_LIST_ITEM_PATTERN = /^(\s*)-\s+(.+)$/;

function stripYamlComment(text) {
  let quote = null;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (quote) {
      if (ch === quote) quote = null;
      else if (quote === '"' && ch === "\\") index += 1;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === "#" && (index === 0 || text[index - 1] === " " || text[index - 1] === "\t")) {
      return text.slice(0, index).trim();
    }
  }
  return text.trim();
}

function unquoteYamlScalar(raw) {
  const cleaned = stripYamlComment(raw);
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"'))
    || (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    return cleaned.slice(1, -1);
  }
  return cleaned;
}

function parseYamlJobId(raw) {
  const value = unquoteYamlScalar(raw);
  assert.match(value, YAML_JOB_ID_PATTERN, `unrecognized needs entry: ${raw}`);
  return value;
}

function splitWorkflowJobs(workflow) {
  const jobsHeader = workflow.indexOf("\njobs:\n");
  assert.ok(jobsHeader >= 0, "workflow must have a jobs: section");
  const lines = workflow.slice(jobsHeader + "\njobs:\n".length).split("\n");
  let jobIndent = null;
  const blocks = new Map();
  let currentId = null;
  let currentLines = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      if (currentId !== null) currentLines.push(line);
      continue;
    }
    const indent = LEADING_SPACES_PATTERN.exec(line)[0].length;
    if (indent === 0) break;
    if (jobIndent === null) jobIndent = indent;
    if (indent === jobIndent) {
      const match = YAML_KEY_LINE_PATTERN.exec(line);
      assert.ok(match, `unrecognized job header: ${line}`);
      assert.equal(
        stripYamlComment(match[4]),
        "",
        `inline job mapping is not allowed in qualification workflow: ${line}`,
      );
      if (currentId !== null) blocks.set(currentId, currentLines.join("\n"));
      assert.ok(!blocks.has(match[3]), `duplicate job id: ${match[3]}`);
      currentId = match[3];
      currentLines = [];
    } else if (currentId !== null) {
      currentLines.push(line);
    }
  }
  if (currentId !== null) blocks.set(currentId, currentLines.join("\n"));
  return blocks;
}

function detectPropertyIndent(block) {
  for (const line of block.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    return LEADING_SPACES_PATTERN.exec(line)[0].length;
  }
  return null;
}

function jobProperties(block) {
  const propIndent = detectPropertyIndent(block);
  if (propIndent === null) return { propIndent: null, entries: [] };
  const lines = block.split("\n");
  const entries = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const indent = LEADING_SPACES_PATTERN.exec(line)[0].length;
    if (indent !== propIndent) continue;
    if (YAML_LIST_ITEM_PATTERN.test(line)) continue;
    const match = YAML_KEY_LINE_PATTERN.exec(line);
    assert.ok(match, `unrecognized job property line: ${line}`);
    entries.push({ key: match[3], value: match[4], lineIndex: index });
  }
  return { propIndent, entries };
}

function getJobScalarProperty(block, key) {
  const { entries } = jobProperties(block);
  const entry = entries.find((item) => item.key === key);
  return entry ? unquoteYamlScalar(entry.value) : null;
}

function hasJobLevelConditionOrContinue(block) {
  const { entries } = jobProperties(block);
  return entries.some((item) => item.key === "if" || item.key === "continue-on-error");
}

function parseJobNeeds(block) {
  const { propIndent, entries } = jobProperties(block);
  const entry = entries.find((item) => item.key === "needs");
  if (!entry) return [];
  const remainder = stripYamlComment(entry.value);
  if (remainder.length > 0) {
    if (remainder.startsWith("[") && remainder.endsWith("]")) {
      const items = remainder
        .slice(1, -1)
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
        .map(parseYamlJobId);
      assert.ok(items.length > 0, `empty needs list: ${remainder}`);
      return items;
    }
    return [parseYamlJobId(remainder)];
  }
  const lines = block.split("\n");
  const deps = [];
  for (let index = entry.lineIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const indent = LEADING_SPACES_PATTERN.exec(line)[0].length;
    const item = YAML_LIST_ITEM_PATTERN.exec(line);
    if (item && indent >= propIndent) {
      deps.push(parseYamlJobId(item[2]));
      continue;
    }
    if (indent <= propIndent) break;
    assert.fail(`unrecognized needs block line: ${line}`);
  }
  assert.ok(deps.length > 0, "needs block has no dependencies");
  return deps;
}

function extractJobPropertyBlock(block, key) {
  const { propIndent, entries } = jobProperties(block);
  const entry = entries.find((item) => item.key === key);
  if (!entry) return "";
  const lines = block.split("\n");
  const collected = [lines[entry.lineIndex]];
  for (let index = entry.lineIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      collected.push(line);
      continue;
    }
    const indent = LEADING_SPACES_PATTERN.exec(line)[0].length;
    if (indent <= propIndent && !YAML_LIST_ITEM_PATTERN.test(line)) break;
    collected.push(line);
  }
  return collected.join("\n");
}

function parseMatrixDirectKeys(strategyText) {
  const lines = strategyText.split("\n");
  const matrixIdx = lines.findIndex((line) => {
    const match = YAML_KEY_LINE_PATTERN.exec(line);
    return match && match[3] === "matrix";
  });
  if (matrixIdx < 0) return [];
  const matrixIndent = LEADING_SPACES_PATTERN.exec(lines[matrixIdx])[0].length;
  let childIndent = null;
  const keys = [];
  for (let index = matrixIdx + 1; index < lines.length; index += 1) {
    const line = lines[index];
    const indent = LEADING_SPACES_PATTERN.exec(line)[0].length;
    if (indent <= matrixIndent) break;
    if (childIndent === null) childIndent = indent;
    if (indent !== childIndent) continue;
    const match = YAML_KEY_LINE_PATTERN.exec(line);
    assert.ok(match, `unrecognized matrix key line: ${line}`);
    keys.push(match[3]);
  }
  return keys;
}

function assertSafeQualificationSteps(block, jobLabel) {
  const lines = structuralYamlLines(block);
  assert.doesNotMatch(
    lines.join("\n"),
    ANY_CONTINUE_ON_ERROR_PATTERN,
    `${jobLabel} must not use continue-on-error on any step`,
  );
  for (const line of lines) {
    const match = STEP_IF_LINE_PATTERN.exec(line);
    if (!match) continue;
    const expr = unquoteYamlScalar(match[1]);
    assert.ok(
      ALLOWED_STEP_IF_PATTERNS.some((pattern) => pattern.test(expr)),
      `${jobLabel} has disallowed step condition: ${expr}`,
    );
  }
}

function expandWorkflowJobNames(workflow) {
  const jobBlocks = splitWorkflowJobs(workflow);
  const expandedToJob = new Map();
  for (const [id, block] of jobBlocks) {
    const name = getJobScalarProperty(block, "name");
    if (!name) continue;
    const strategyText = structuralYamlLines(extractJobPropertyBlock(block, "strategy")).join("\n");
    const matrixKeys = parseMatrixDirectKeys(strategyText);
    let expanded;
    if (name === "Quality Gate (Node ${{ matrix.node }})") {
      assert.deepEqual(matrixKeys, ["include"], "Quality Gate matrix must only define include:");
      const nodes = [...strategyText.matchAll(NODE_MATRIX_PATTERN)].map((match) =>
        unquoteYamlScalar(match[1]),
      );
      expanded = nodes.map((node) => `Quality Gate (Node ${node})`);
    } else if (name === "Container Gate (${{ matrix.platform }})") {
      assert.deepEqual(matrixKeys, ["include"], "Container Gate matrix must only define include:");
      const platforms = [...strategyText.matchAll(PLATFORM_MATRIX_PATTERN)].map((match) =>
        unquoteYamlScalar(match[1]),
      );
      expanded = platforms.map((platform) => `Container Gate (${platform})`);
    } else if (name === "Gateway Modes (${{ matrix.mode }})") {
      assert.deepEqual(matrixKeys, ["mode"], "Gateway Modes matrix must only define mode:");
      const modes = (MODE_MATRIX_PATTERN.exec(strategyText)?.[1] ?? "")
        .split(LIST_SEPARATOR_PATTERN)
        .map(unquoteYamlScalar)
        .filter(Boolean);
      expanded = modes.map((mode) => `Gateway Modes (${mode})`);
    } else if (name === "Critical Journeys (${{ matrix.browser }})") {
      assert.deepEqual(matrixKeys, ["browser"], "Critical Journeys matrix must only define browser:");
      const browsers = (BROWSER_MATRIX_PATTERN.exec(strategyText)?.[1] ?? "")
        .split(LIST_SEPARATOR_PATTERN)
        .map(unquoteYamlScalar)
        .filter(Boolean);
      expanded = browsers.map((browser) => `Critical Journeys (${browser})`);
    } else {
      if (QUALIFICATION_JOBS.includes(name) || id === "qualification-source") {
        assert.deepEqual(matrixKeys, [], `${name} must not define an unsupported matrix`);
      }
      expanded = [name];
    }
    for (const expandedName of expanded) {
      assert.ok(
        !expandedToJob.has(expandedName),
        `duplicate workflow job name: ${expandedName}`,
      );
      expandedToJob.set(expandedName, { id, block });
    }
  }
  return expandedToJob;
}

function structuralYamlLines(block) {
  const result = [];
  let inBlockScalar = false;
  let blockScalarIndent = 0;
  for (const line of block.split("\n")) {
    const trimmed = line.trim();
    const indent = LEADING_SPACES_PATTERN.exec(line)[0].length;
    if (inBlockScalar) {
      if (trimmed !== "" && indent <= blockScalarIndent) {
        inBlockScalar = false;
      } else {
        continue;
      }
    }
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const scalarMatch = BLOCK_SCALAR_HEADER_PATTERN.exec(line);
    if (scalarMatch) {
      inBlockScalar = true;
      blockScalarIndent = scalarMatch[1].length;
      result.push(line);
      continue;
    }
    if (INLINE_RUN_STEP_PATTERN.test(line)) {
      // Strip the inline run script value so shell braces are not mistaken for YAML flow mappings.
      result.push(line.slice(0, line.indexOf(":") + 1));
      continue;
    }
    result.push(line);
  }
  return result;
}

function stripQuotedScalars(text) {
  let out = "";
  let quote = null;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (quote) {
      if (ch === quote) quote = null;
      else if (quote === '"' && ch === "\\") index += 1;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else {
      out += ch;
    }
  }
  return out;
}

function assertNoFlowMappings(block, jobLabel) {
  for (const line of structuralYamlLines(block)) {
    const uncommented = stripYamlComment(line);
    const withoutExpressions = uncommented.replace(GH_EXPRESSION_PATTERN, "");
    const unquoted = stripQuotedScalars(withoutExpressions);
    assert.ok(
      !unquoted.includes("{") && !unquoted.includes("}"),
      `${jobLabel} must not use flow-style YAML mappings: ${line}`,
    );
  }
}

function assertCiQualificationGates(workflow) {
  assert.match(workflow, WORKFLOW_CALL_PATTERN, "ci.yml must be callable from release.yml");
  const jobBlocks = splitWorkflowJobs(workflow);
  const qualificationSource = jobBlocks.get("qualification-source");
  assert.ok(qualificationSource, "qualification-source job is missing from .github/workflows/ci.yml");
  assertNoFlowMappings(qualificationSource, "qualification-source");
  const sourceName = getJobScalarProperty(qualificationSource, "name") ?? "";
  assert.ok(sourceName.startsWith("Qualification Source ("), "Qualification Source name is missing");
  assert.doesNotMatch(
    structuralYamlLines(qualificationSource).join("\n"),
    ANY_IF_OR_CONTINUE_PATTERN,
    "Qualification Source and its steps must not be conditional or continue-on-error",
  );

  const expandedToJob = expandWorkflowJobNames(workflow);
  const requiredJobIds = new Set(["qualification-source"]);

  for (const job of QUALIFICATION_JOBS) {
    const entry = expandedToJob.get(job);
    assert.ok(entry, `${job} is not a job in .github/workflows/ci.yml`);
    assertNoFlowMappings(entry.block, job);
    assert.equal(
      hasJobLevelConditionOrContinue(entry.block),
      false,
      `${job} must not be conditional or continue-on-error on workflow_call`,
    );
    assert.doesNotMatch(
      structuralYamlLines(entry.block).join("\n"),
      MATRIX_EXCLUDE_PATTERN,
      `${job} must not exclude matrix legs`,
    );
    assertSafeQualificationSteps(entry.block, job);
    requiredJobIds.add(entry.id);
  }

  // Transitive prerequisites (e.g., `image` for starter and browser jobs) must
  // also run unconditionally so dependent qualification jobs are never skipped.
  const queue = [...requiredJobIds];
  while (queue.length > 0) {
    const jobId = queue.pop();
    const block = jobBlocks.get(jobId);
    assert.ok(block, `required prerequisite job ${jobId} is missing from .github/workflows/ci.yml`);
    assertNoFlowMappings(block, jobId);
    for (const dep of parseJobNeeds(block)) {
      if (requiredJobIds.has(dep)) continue;
      const depBlock = jobBlocks.get(dep);
      assert.ok(depBlock, `prerequisite job ${dep} (needed by ${jobId}) is missing from ci.yml`);
      assertNoFlowMappings(depBlock, `prerequisite job ${dep}`);
      assert.equal(
        hasJobLevelConditionOrContinue(depBlock),
        false,
        `prerequisite job ${dep} must not be conditional or continue-on-error on workflow_call`,
      );
      assertSafeQualificationSteps(depBlock, `prerequisite job ${dep}`);
      requiredJobIds.add(dep);
      queue.push(dep);
    }
  }
}

function assertReleaseWorkflowGates(releaseWorkflow) {
  const jobs = splitWorkflowJobs(releaseWorkflow);
  const qualityGates = jobs.get("quality-gates");
  const docker = jobs.get("docker");
  const manifest = jobs.get("docker-manifest");
  const createRelease = jobs.get("create-release");

  assert.ok(qualityGates, "release.yml must define quality-gates");
  assert.ok(docker, "release.yml must define docker");
  assert.ok(manifest, "release.yml must define docker-manifest");
  assert.ok(createRelease, "release.yml must define create-release");

  assert.equal(getJobScalarProperty(qualityGates, "uses"), "./.github/workflows/ci.yml");
  assert.deepEqual(parseJobNeeds(docker), ["quality-gates", "release-metadata"]);
  assert.deepEqual(parseJobNeeds(manifest), ["docker", "release-metadata"]);
  assert.deepEqual(parseJobNeeds(createRelease), ["docker-manifest", "release-metadata"]);

  for (const [name, block] of [
    ["quality-gates", qualityGates],
    ["docker", docker],
    ["docker-manifest", manifest],
    ["create-release", createRelease],
  ]) {
    assertNoFlowMappings(block, name);
    assert.equal(
      hasJobLevelConditionOrContinue(block),
      false,
      `${name} must not override gate failures with if: or continue-on-error:`,
    );
  }
}

describe("qualification metadata validation", () => {
  const validQualified = {
    status: "qualified",
    ci_evidence: "https://github.com/ferrum-edge/ferrum-foundry/actions/runs/123",
    source_commit: "a".repeat(40),
    tested_commit: "b".repeat(40),
    run_attempt: 1,
  };
  const validPending = {
    status: "pending",
    ci_evidence: null,
    source_commit: null,
    tested_commit: null,
    run_attempt: null,
  };

  it("accepts valid pending and qualified metadata", () => {
    assert.deepEqual(qualificationErrors(validPending), []);
    assert.deepEqual(qualificationErrors(validQualified), []);
  });

  it("keeps pending evidence null and refuses extra or invalid qualification fields", () => {
    for (const field of ["ci_evidence", "source_commit", "tested_commit", "run_attempt"]) {
      const pending = { ...validPending, [field]: validQualified[field] };
      assert.ok(qualificationErrors(pending).some((error) => error.includes(field)));
    }
    assert.ok(
      qualificationErrors({ ...validQualified, extra: "unreviewed" }).some((error) =>
        error.includes("only status and the four hosted evidence fields"),
      ),
    );
    assert.ok(
      qualificationErrors({ ...validPending, status: "unknown" }).some((error) =>
        error.includes('qualification.status must be "pending" or "qualified"'),
      ),
    );
    for (const change of [
      { ci_evidence: "https://example.com/runs/123" },
      { ci_evidence: "https://github.com/ferrum-edge/ferrum-foundry/actions/runs/0" },
      { ci_evidence: [validQualified.ci_evidence] },
      { source_commit: "not-a-sha" },
      { source_commit: [validQualified.source_commit] },
      { tested_commit: "short" },
      { tested_commit: [validQualified.tested_commit] },
      { run_attempt: 0 },
      { run_attempt: 1.5 },
    ]) {
      assert.ok(qualificationErrors({ ...validQualified, ...change }).length > 0);
    }
  });
});

describe("pre-publication qualification gates", () => {
  it("lists every required pairing gate, including the production-profile smoke test", () => {
    assert.equal(QUALIFICATION_WORKFLOW, ".github/workflows/ci.yml");
    assert.deepEqual(QUALIFICATION_JOBS, [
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
    ]);
  });

  it("runs every qualification job unconditionally in ci.yml on workflow_call", () => {
    const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
    assertCiQualificationGates(workflow);

    // Matrix expansion is scoped to each job block, so dropping linux/arm64 from
    // Container Gate cannot be masked by the main-only docker job's matrix.
    const containerStart = workflow.indexOf("\n  container:\n");
    const dockerStart = workflow.indexOf("\n  docker:\n");
    assert.ok(containerStart >= 0 && dockerStart > containerStart);
    const withoutArm64Container =
      workflow.slice(0, containerStart)
      + workflow.slice(containerStart, dockerStart).replace(
        "          - platform: linux/arm64\n            arch_dir: arm64\n",
        "",
      )
      + workflow.slice(dockerStart);
    assert.notEqual(withoutArm64Container, workflow);
    assert.throws(
      () => assertCiQualificationGates(withoutArm64Container),
      /Container Gate \(linux\/arm64\)/,
    );

    // A duplicate job display name cannot mask a conditional required job.
    const withDuplicateJobName = workflow.replace(
      "  gateway-contract:\n",
      "  gateway-contract-shadow:\n    name: Pinned Gateway Contract\n    runs-on: ubuntu-26.04\n    steps:\n      - run: echo shadow\n\n  gateway-contract:\n",
    );
    assert.notEqual(withDuplicateJobName, workflow);
    assert.throws(
      () => assertCiQualificationGates(withDuplicateJobName),
      /duplicate workflow job name: Pinned Gateway Contract/,
    );

    // Shell text inside the same job's `run:` block cannot impersonate a missing matrix leg.
    const mutatedDockerStart = withoutArm64Container.indexOf("\n  docker:\n");
    assert.ok(mutatedDockerStart > containerStart);
    const arm64OnlyInShellText =
      withoutArm64Container.slice(0, containerStart)
      + withoutArm64Container.slice(containerStart, mutatedDockerStart).replace(
        "    steps:\n",
        "    steps:\n      - name: Fake platform text\n        run: |\n          cat <<'EOF'\n          - platform: linux/arm64\n          EOF\n",
      )
      + withoutArm64Container.slice(mutatedDockerStart);
    assert.notEqual(arm64OnlyInShellText, withoutArm64Container);
    assert.throws(
      () => assertCiQualificationGates(arm64OnlyInShellText),
      /Container Gate \(linux\/arm64\)/,
    );

    // Excluding a browser leg or adding an extra matrix dimension must fail closed.
    for (const excludeKey of ["exclude", '"exclude"', "'exclude'"]) {
      const withExcludedWebkit = workflow.replace(
        "        browser: [firefox, webkit]\n",
        `        browser: [firefox, webkit]\n        ${excludeKey}:\n          - browser: webkit\n`,
      );
      assert.notEqual(withExcludedWebkit, workflow);
      assert.throws(
        () => assertCiQualificationGates(withExcludedWebkit),
        /must only define browser|must not exclude matrix legs/,
      );
    }
    const withExtraMatrixDimension = workflow.replace(
      "        browser: [firefox, webkit]\n",
      "        browser: [firefox, webkit]\n        variant: [a, b]\n",
    );
    assert.notEqual(withExtraMatrixDimension, workflow);
    assert.throws(
      () => assertCiQualificationGates(withExtraMatrixDimension),
      /must only define browser/,
    );

    // Making a verification step branch-only or continue-on-error must fail closed.
    const verifyStep = "      - name: Log in, and check the forwarded headers nginx sends oauth2-proxy\n";
    const withMainOnlyStep = workflow.replace(
      verifyStep,
      `${verifyStep}        if: github.ref == 'refs/heads/main'\n`,
    );
    assert.notEqual(withMainOnlyStep, workflow);
    assert.throws(
      () => assertCiQualificationGates(withMainOnlyStep),
      /disallowed step condition/,
    );
    const withContinueOnErrorStep = workflow.replace(
      verifyStep,
      `${verifyStep}        continue-on-error: true\n`,
    );
    assert.notEqual(withContinueOnErrorStep, workflow);
    assert.throws(
      () => assertCiQualificationGates(withContinueOnErrorStep),
      /must not use continue-on-error/,
    );

    // Disabling Qualification Source or its verification step must fail closed.
    const withDisabledSource = workflow.replace(
      "  qualification-source:\n",
      "  qualification-source:\n    if: false\n",
    );
    assert.notEqual(withDisabledSource, workflow);
    assert.throws(
      () => assertCiQualificationGates(withDisabledSource),
      /Qualification Source and its steps must not be conditional/,
    );
    const withDisabledSourceStep = workflow.replace(
      "      - name: Bind the checkout to the hosted workflow source\n",
      "      - name: Bind the checkout to the hosted workflow source\n        if: false\n",
    );
    assert.notEqual(withDisabledSourceStep, workflow);
    assert.throws(
      () => assertCiQualificationGates(withDisabledSourceStep),
      /Qualification Source and its steps must not be conditional/,
    );
    const withFirstKeyContinueOnError = workflow.replace(
      "      - uses: actions/checkout@",
      "      - continue-on-error: true\n        uses: actions/checkout@",
    );
    assert.notEqual(withFirstKeyContinueOnError, workflow);
    assert.throws(
      () => assertCiQualificationGates(withFirstKeyContinueOnError),
      /Qualification Source and its steps must not be conditional/,
    );

    const withConditionalSourcePrereq = workflow.replace(
      "  qualification-source:\n",
      "  source-preflight:\n    if: github.ref == 'refs/heads/main'\n    runs-on: ubuntu-26.04\n    steps: []\n\n  qualification-source:\n    needs: source-preflight\n",
    );
    assert.notEqual(withConditionalSourcePrereq, workflow);
    assert.throws(
      () => assertCiQualificationGates(withConditionalSourcePrereq),
      /prerequisite job source-preflight must not be conditional/,
    );

    // Same-indent block-style YAML sequences under `needs:` are valid YAML and must parse cleanly.
    const sameIndentNeedsValid = workflow.replace(
      "    needs: image\n",
      "    needs:\n    - image\n",
    );
    assert.notEqual(sameIndentNeedsValid, workflow);
    assert.doesNotThrow(() => assertCiQualificationGates(sameIndentNeedsValid));

    // Making a prerequisite job (including quoted, commented, same-indent block list, or reindented needs)
    // conditional would skip downstream gates on release tags.
    for (const needsLine of [
      "    needs: image-preflight\n",
      '    needs: "image-preflight"\n',
      "    needs: image-preflight # prereq\n",
      "    needs:\n    - image-preflight\n",
    ]) {
      const withConditionalPrereq = workflow.replace(
        "  image:\n",
        "  image-preflight:\n    if: github.ref == 'refs/heads/main'\n    runs-on: ubuntu-26.04\n    steps: []\n\n  image:\n"
          + needsLine,
      );
      assert.notEqual(withConditionalPrereq, workflow);
      assert.throws(
        () => assertCiQualificationGates(withConditionalPrereq),
        /prerequisite job image-preflight must not be conditional/,
      );
    }

    const imageStart = workflow.indexOf("\n  image:\n");
    const starterStart = workflow.indexOf("\n  starter:\n");
    assert.ok(imageStart >= 0 && starterStart > imageStart);
    const reindentedImage =
      workflow.slice(0, imageStart)
      + "\n  image-preflight:\n    if: github.ref == 'refs/heads/main'\n    runs-on: ubuntu-26.04\n    steps: []\n"
      + "\n  image:\n      needs: \"image-preflight\" # prereq\n"
      + workflow.slice(imageStart + "\n  image:\n".length, starterStart).replace(/^(?= +\S)/gm, "  ")
      + workflow.slice(starterStart);
    assert.throws(
      () => assertCiQualificationGates(reindentedImage),
      /prerequisite job image-preflight must not be conditional/,
    );

    // Inline flow-style YAML job mappings cannot hide conditions on the header line
    // or on the indented line immediately following the job header.
    const inlineImageJob =
      workflow.slice(0, imageStart)
      + "\n  image: { if: github.ref == 'refs/heads/main', runs-on: ubuntu-26.04, steps: [] }\n"
      + workflow.slice(starterStart);
    assert.throws(
      () => assertCiQualificationGates(inlineImageJob),
      /inline job mapping is not allowed/,
    );
    const nextLineFlowImageJob =
      workflow.slice(0, imageStart)
      + "\n  image:\n    { if: github.ref == 'refs/heads/main', runs-on: ubuntu-26.04, steps: [] }\n"
      + workflow.slice(starterStart);
    assert.throws(
      () => assertCiQualificationGates(nextLineFlowImageJob),
      /unrecognized job property line|flow-style YAML mappings/,
    );

    // Nested flow-style matrix or step mappings cannot hide excludes or conditions.
    const flowMatrixExclude = workflow.replace(
      "      matrix:\n        browser: [firefox, webkit]\n",
      "      matrix: { browser: [firefox, webkit], exclude: [{ browser: webkit }] }\n",
    );
    assert.notEqual(flowMatrixExclude, workflow);
    assert.throws(
      () => assertCiQualificationGates(flowMatrixExclude),
      /must only define browser|flow-style YAML mappings|must not exclude matrix legs|is not a job/,
    );
    const flowSourceStep = workflow.replace(
      "      - name: Bind the checkout to the hosted workflow source\n",
      "      - { name: Bind, if: github.ref == 'refs/heads/main', run: 'true' }\n      - name: Bind the checkout to the hosted workflow source\n",
    );
    assert.notEqual(flowSourceStep, workflow);
    assert.throws(
      () => assertCiQualificationGates(flowSourceStep),
      /flow-style YAML mappings/,
    );

    // Sibling step fields following `- run: |` must still be scanned for `if:` and flow mappings.
    const runFirstWithIf = workflow.replace(
      "      - name: Bind the checkout to the hosted workflow source\n",
      "      - run: |\n          echo hi\n        if: false\n      - name: Bind the checkout to the hosted workflow source\n",
    );
    assert.notEqual(runFirstWithIf, workflow);
    assert.throws(
      () => assertCiQualificationGates(runFirstWithIf),
      /Qualification Source and its steps must not be conditional/,
    );
    const runFirstWithFlowEnv = workflow.replace(
      "      - name: Bind the checkout to the hosted workflow source\n",
      "      - run: |\n          echo hi\n        env: { FOO: bar }\n      - name: Bind the checkout to the hosted workflow source\n",
    );
    assert.notEqual(runFirstWithFlowEnv, workflow);
    assert.throws(
      () => assertCiQualificationGates(runFirstWithFlowEnv),
      /flow-style YAML mappings/,
    );
  });

  it("gates release builds on Pre-publication Gates running ci.yml on the tagged commit", () => {
    const releaseWorkflow = readFileSync(
      new URL("../.github/workflows/release.yml", import.meta.url),
      "utf8",
    );
    assertReleaseWorkflowGates(releaseWorkflow);

    // Adding unquoted or quoted `if` / `continue-on-error` to docker would bypass failed gates.
    for (const bypassLine of [
      "    if: ${{ always() }}\n",
      '    "if": ${{ always() }}\n',
      "    'if': ${{ always() }}\n",
      '    "continue-on-error": true\n',
    ]) {
      const mutated = releaseWorkflow.replace(
        "    needs: [quality-gates, release-metadata]\n",
        `    needs: [quality-gates, release-metadata]\n${bypassLine}`,
      );
      assert.notEqual(mutated, releaseWorkflow);
      assert.throws(
        () => assertReleaseWorkflowGates(mutated),
        /must not override gate failures/,
      );
    }
  });
});
