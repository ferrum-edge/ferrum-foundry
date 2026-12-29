import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  QUALIFICATION_CALLER_JOB,
  QUALIFICATION_JOBS,
  QUALIFICATION_WORKFLOW,
  fetchCurrentRunJobs,
  qualificationErrors,
  requiredReleaseGateJobNames,
  verifyCurrentRunGates,
  verifyReleaseGateJobs,
} from "./hosted-qualification.mjs";

const LEADING_SPACES_PATTERN = /^ */;
const ANY_IF_OR_CONTINUE_PATTERN = /(?:^|[\s,{]|-\s+)['"]?(?:if|continue-on-error)['"]?\s*:/m;
const QUOTED_YAML_KEY_PATTERN = /^\s*(?:-\s+)?(?:"(?:\\.|[^"\\])*"|'(?:''|[^'])*')\s*:/;
const LEADING_QUOTE_LINE_PATTERN = /^\s*(?:-\s+)?['"]/;
const QUOTED_LIST_ITEM_LINE_PATTERN =
  /^\s*-\s+(?:"(?:\\.|[^"\\])*"|'(?:''|[^'])*')\s*(?:#.*)?$/;
const EXPLICIT_YAML_KEY_PATTERN = /^\s*(?:-\s+)?[?:](?:\s|$)/;
const YAML_MERGE_KEY_PATTERN = /^\s*(?:-\s+)?<<\s*:/;
const FAILURE_STEP_NAME_PATTERN = /^(?:Show .* logs on failure|Upload browser evidence on failure)$/;
const FAILURE_IF_PATTERN = /^failure\(\)$/;
const ALWAYS_IF_PATTERN = /^always\(\)$/;
const SCHEMA_HASH_IF_PATTERN =
  /^\$\{\{\s*always\(\)\s*&&\s*steps\.guided-schemas\.outcome\s*!=\s*'skipped'\s*\}\}$/;
const SCHEMA_UPLOAD_IF_PATTERN =
  /^\$\{\{\s*always\(\)\s*&&\s*steps\.schema-hash\.outcome\s*==\s*'success'\s*\}\}$/;
const GATEWAY_MODES_IF_PATTERN =
  /^\$\{\{\s*!cancelled\(\)\s*&&\s*steps\.up\.outcome\s*==\s*'success'(?:\s*&&\s*(matrix\.mode\s*==\s*'[a-z-]+'|\(matrix\.mode\s*==\s*'[a-z-]+'(?:\s*\|\|\s*matrix\.mode\s*==\s*'[a-z-]+')*\)))?\s*\}\}$/;
const GATEWAY_MODE_LITERAL_PATTERN = /matrix\.mode\s*==\s*'([a-z-]+)'/g;
const GATEWAY_MODES_EXPECTED_STEPS = new Map([
  ["Seed twice and verify canonical backup state on this database", ["postgres", "mysql", "mongodb"]],
  ["Write through Foundry on the control plane and see the data plane serve it", ["cp-dp"]],
  ["Verify writable capability parity on the control plane", ["cp-dp"]],
  ["Verify read-only capability parity", ["file", "cp-dp", "mesh"]],
  ["Verify every page read through the BFF", null],
]);
const MATRIX_EXCLUDE_PATTERN = /(?:^|[\s,{])['"]?exclude['"]?\s*:/m;
const BLOCK_SCALAR_HEADER_PATTERN = /^(\s*(?:-\s+)?)['"]?[A-Za-z0-9_-]+['"]?\s*:\s*[|>](?:[+-]?\d?|\d[+-]?)\s*(?:#.*)?$/;
const INLINE_RUN_STEP_PATTERN = /^\s*(?:-\s+)?['"]?run['"]?\s*:/;
const GH_EXPRESSION_PATTERN = /\$\{\{[\s\S]*?\}\}/g;
const LIST_SEPARATOR_PATTERN = /,\s*/;
const YAML_JOB_ID_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const YAML_KEY_LINE_PATTERN = /^(\s*)(['"]?)([A-Za-z0-9_-]+)\2\s*:(.*)$/;
const YAML_LIST_ITEM_PATTERN = /^(\s*)-\s+(.+)$/;
const YAML_LIST_ITEM_OPEN_PATTERN = /^(\s*-\s+)(.+)$/;
const BARE_LIST_ITEM_PATTERN = /^(\s*)-\s*(?:#.*)?$/;
const ENVIRONMENT_NAME_PATTERN = /^[A-Za-z0-9_.-]+$/;
const SECRETS_WORD_PATTERN = /\bsecrets\b/i;
const OTHER_SECRET_PATTERN = /\bsecrets\.(?!DOCKERHUB_)[A-Za-z_][A-Za-z0-9_-]*/gi;
const YAML_ESCAPE_PATTERN =
  /\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|(\r?\n[ \t]*)|[^\r\n])/g;
// The lookahead finds a name after every `&` or `*`, also one inside another name.
const YAML_ANCHOR_PATTERN = /(?=&([^\s,[\]{}]+?):?(?:[\s,[\]{}]|$))/g;
const YAML_ALIAS_PATTERN = /(?=\*([^\s,[\]{}]+?):?(?:[\s,[\]{}]|$))/g;
const NODE_MAJOR_PATTERN = /^\d+$/;
const ENGINE_NODE_FLOOR_PATTERN = /\^(\d+)\.(\d+\.\d+)/g;
const LINUX_PLATFORM_PATTERN = /^linux\/([a-z0-9]+)$/;
const BLOCK_SCALAR_VALUE_PATTERN = /^([|>])([+-]?\d?|\d[+-]?)\s*(?:#.*)?$/;
const MATRIX_PLATFORM_EXPR_PATTERN = /^\$\{\{\s*matrix\.platform\s*\}\}$/;
const WORKFLOW_DEFAULTS_PATTERN = /^defaults\s*:/m;
const QUALITY_REQUIRED_COMMANDS = [
  "npm ci",
  "npm run lint -- --max-warnings 0",
  "npm run typecheck",
  "npm run test:coverage",
];

function stripShellComments(script) {
  return script
    .split("\n")
    .map((line) => {
      let quote = null;
      for (let index = 0; index < line.length; index += 1) {
        const ch = line[index];
        if (quote) {
          if (ch === quote) quote = null;
          else if (quote === '"' && ch === "\\") index += 1;
        } else if (ch === "'" || ch === '"') {
          quote = ch;
        } else if (ch === "#" && (index === 0 || line[index - 1] === " " || line[index - 1] === "\t")) {
          return line.slice(0, index);
        }
      }
      return line;
    })
    .join("\n");
}

function nonEmptyShellLines(script) {
  return stripShellComments(script)
    .replace(/\\\n/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function splitSimpleShellCommands(script) {
  const joined = stripShellComments(script).replace(/\\\n/g, " ");
  const commands = [];
  let current = "";
  let quote = null;

  for (let index = 0; index < joined.length; index += 1) {
    const ch = joined[index];
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      else if (quote === '"' && ch === "\\" && index + 1 < joined.length) {
        index += 1;
        current += joined[index];
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "\n" || ch === ";" || ch === "|" || ch === "&") {
      const trimmed = current.trim();
      if (trimmed) commands.push(trimmed);
      current = "";
      if ((ch === "|" || ch === "&") && joined[index + 1] === ch) {
        index += 1;
      }
      continue;
    }
    current += ch;
  }
  const trimmed = current.trim();
  if (trimmed) commands.push(trimmed);
  return commands;
}

function tokenizeShellWords(command) {
  const words = [];
  let current = "";
  let quote = null;
  let hasToken = false;

  for (let index = 0; index < command.length; index += 1) {
    const ch = command[index];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (quote === '"' && ch === "\\" && index + 1 < command.length) {
        index += 1;
        current += command[index];
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (hasToken) {
        words.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (hasToken) words.push(current);
  return words;
}

function findDockerBuildArgStart(words) {
  for (let index = 0; index < words.length; index += 1) {
    if (words[index] !== "docker") continue;
    if (words[index + 1] === "build") return index + 2;
    if (words[index + 1] === "buildx" && words[index + 2] === "build") return index + 3;
  }
  return -1;
}

function extractDockerBuildPlatforms(words, argStart) {
  const platforms = [];
  for (let index = argStart; index < words.length; index += 1) {
    const word = words[index];
    if (word === "--platform" && index + 1 < words.length) {
      platforms.push(words[index + 1]);
      index += 1;
    } else if (word.startsWith("--platform=")) {
      platforms.push(word.slice("--platform=".length));
    }
  }
  return platforms;
}

function parseYamlBlockScalar(headerRawVal, lines, startIndex, ownerIndent) {
  const match = BLOCK_SCALAR_VALUE_PATTERN.exec(headerRawVal.trim());
  if (!match) return null;
  const style = match[1];
  const indicator = match[2];
  const digitMatch = /[1-9]/.exec(indicator);
  const explicitIndent = digitMatch ? ownerIndent + Number(digitMatch[0]) : null;
  let contentIndent = explicitIndent;
  const rawBody = [];
  let lastIndex = startIndex;

  for (let index = startIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();
    const indent = LEADING_SPACES_PATTERN.exec(line)[0].length;
    if (trimmed !== "" && indent <= ownerIndent) break;
    if (trimmed !== "" && contentIndent === null) {
      contentIndent = indent;
    }
    rawBody.push(line);
    lastIndex = index;
  }

  const baseIndent = contentIndent ?? ownerIndent + 1;
  // In YAML 1.2 section 8.1.3, whitespace-only lines longer than baseIndent retain spaces
  // after dedenting and act as more-indented lines rather than empty lines.
  const dedented = rawBody.map((line) => {
    if (line.length > baseIndent) return line.slice(baseIndent);
    return line.trim() === "" ? "" : line.slice(Math.min(baseIndent, line.length));
  });
  while (dedented.length > 0 && dedented[dedented.length - 1] === "") {
    dedented.pop();
  }

  let value;
  if (style === "|") {
    value = dedented.join("\n");
  } else {
    // YAML 1.2 section 8.1.3: folded style preserves newlines around more-indented lines and blank lines.
    let out = "";
    let prevWasMoreIndented = false;
    let emptyLines = 0;
    for (const line of dedented) {
      if (line === "") {
        emptyLines += 1;
        continue;
      }
      const isMoreIndented = line.startsWith(" ") || line.startsWith("\t");
      if (out.length === 0) {
        out = line;
      } else if (isMoreIndented || prevWasMoreIndented) {
        out += "\n".repeat(emptyLines + 1) + line;
      } else if (emptyLines > 0) {
        out += "\n".repeat(emptyLines) + line;
      } else {
        out += ` ${line}`;
      }
      prevWasMoreIndented = isMoreIndented;
      emptyLines = 0;
    }
    value = out;
  }
  return { value: value.trim(), lastIndex };
}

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
    if (YAML_LIST_ITEM_PATTERN.test(line) || BARE_LIST_ITEM_PATTERN.test(line)) continue;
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

/**
 * `getJobScalarProperty`, but failing on a value that continues on another
 * line: the first line alone would then read as a different value.
 */
function getJobSingleLineProperty(block, key) {
  const further = extractJobPropertyBlock(block, key)
    .split("\n")
    .slice(1)
    .filter((line) => line.trim() !== "" && !line.trim().startsWith("#"));
  assert.deepEqual(further, [], `${key} continues on another line`);
  return getJobScalarProperty(block, key);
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
    if (indent <= propIndent && !YAML_LIST_ITEM_PATTERN.test(line) && !BARE_LIST_ITEM_PATTERN.test(line)) {
      break;
    }
    collected.push(line);
  }
  return collected.join("\n");
}

/**
 * The environment a job names, in lower case because GitHub compares names
 * without case, or `null`. Fails on a form it cannot read, an expression or an
 * alias for example, because that could be any environment.
 */
function jobEnvironment(id, block) {
  const property = extractJobPropertyBlock(block, "environment");
  if (property === "") return null;
  const name = getJobScalarProperty(block, "environment") === ""
    ? getJobSingleLineProperty(property.split("\n").slice(1).join("\n"), "name") ?? ""
    : getJobSingleLineProperty(block, "environment");
  assert.match(name, ENVIRONMENT_NAME_PATTERN, `cannot read the environment of ${id}: ${property}`);
  return name.toLowerCase();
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

function assertNoObfuscatedYaml(block, jobLabel) {
  const lines = structuralYamlLines(block);
  for (const line of lines) {
    assert.doesNotMatch(
      line,
      EXPLICIT_YAML_KEY_PATTERN,
      `${jobLabel} must not use explicit YAML keys: ${line}`,
    );
    assert.doesNotMatch(
      line,
      YAML_MERGE_KEY_PATTERN,
      `${jobLabel} must not use YAML merge keys: ${line}`,
    );
    assert.doesNotMatch(
      line,
      QUOTED_YAML_KEY_PATTERN,
      `${jobLabel} must not use quoted YAML keys: ${line}`,
    );
    if (LEADING_QUOTE_LINE_PATTERN.test(line)) {
      assert.match(
        line,
        QUOTED_LIST_ITEM_LINE_PATTERN,
        `${jobLabel} must not use quoted YAML keys or multiline quoted scalars: ${line}`,
      );
    }
  }
  // Strip single-line and multiline `${{ ... }}` expressions across the structural block
  // before checking for flow-style `{` / `}` YAML mappings.
  const uncommentedBlock = lines.map(stripYamlComment).join("\n");
  const withoutExpressions = uncommentedBlock.replace(GH_EXPRESSION_PATTERN, "");
  for (const line of withoutExpressions.split("\n")) {
    const unquoted = stripQuotedScalars(line);
    assert.ok(
      !unquoted.includes("{") && !unquoted.includes("}"),
      `${jobLabel} must not use flow-style YAML mappings: ${line}`,
    );
  }
}

function parseMatrixBlock(strategyText, jobLabel) {
  const lines = strategyText.split("\n");
  const matrixIdx = lines.findIndex((line) => {
    const match = YAML_KEY_LINE_PATTERN.exec(line);
    return match && match[3] === "matrix";
  });
  if (matrixIdx < 0) return { hasMatrix: false, directKeys: [], matrixLines: [] };
  const matrixHeader = YAML_KEY_LINE_PATTERN.exec(lines[matrixIdx]);
  assert.equal(
    stripYamlComment(matrixHeader[4]),
    "",
    `${jobLabel} matrix must be a static block mapping, not an inline expression`,
  );
  const matrixIndent = LEADING_SPACES_PATTERN.exec(lines[matrixIdx])[0].length;
  let childIndent = null;
  const directKeys = [];
  const matrixLines = [];
  for (let index = matrixIdx + 1; index < lines.length; index += 1) {
    const line = lines[index];
    const indent = LEADING_SPACES_PATTERN.exec(line)[0].length;
    if (indent <= matrixIndent) break;
    matrixLines.push(line);
    if (childIndent === null) childIndent = indent;
    if (indent !== childIndent) continue;
    // Indentless block sequence items (e.g. `include:\n- node: 22`) sit at childIndent
    // but belong to the preceding matrix key rather than starting a new direct key.
    if (YAML_LIST_ITEM_PATTERN.test(line) || BARE_LIST_ITEM_PATTERN.test(line)) continue;
    const match = YAML_KEY_LINE_PATTERN.exec(line);
    assert.ok(match, `unrecognized matrix key line: ${line}`);
    directKeys.push(match[3]);
  }
  return { hasMatrix: true, directKeys, matrixLines };
}

function parseIncludeRows(matrixLines, jobLabel) {
  const includeIdx = matrixLines.findIndex((line) => {
    const match = YAML_KEY_LINE_PATTERN.exec(line);
    return match && match[3] === "include";
  });
  if (includeIdx < 0) return [];
  const includeIndent = LEADING_SPACES_PATTERN.exec(matrixLines[includeIdx])[0].length;
  let itemIndent = null;
  let currentRow = null;
  let entryPropIndent = null;
  const rows = [];

  for (let index = includeIdx + 1; index < matrixLines.length; index += 1) {
    const line = matrixLines[index];
    const indent = LEADING_SPACES_PATTERN.exec(line)[0].length;
    const bareMatch = BARE_LIST_ITEM_PATTERN.exec(line);
    const openMatch = !bareMatch ? YAML_LIST_ITEM_OPEN_PATTERN.exec(line) : null;
    const isListItem = Boolean(openMatch || bareMatch);

    if (isListItem && (itemIndent === null ? indent >= includeIndent : indent === itemIndent)) {
      if (itemIndent === null) itemIndent = indent;
      if (currentRow !== null) rows.push(currentRow);
      currentRow = new Map();
      if (openMatch) {
        // Compute property indent per row so varied spacing after `-` works on every row.
        entryPropIndent = openMatch[1].length;
        const inlineKey = YAML_KEY_LINE_PATTERN.exec(openMatch[2]);
        assert.ok(inlineKey, `${jobLabel} include row has unrecognized inline property: ${line}`);
        currentRow.set(inlineKey[3], unquoteYamlScalar(inlineKey[4]));
      } else {
        entryPropIndent = null;
      }
      continue;
    }

    if (indent <= includeIndent && !isListItem) break;
    if (currentRow === null) {
      assert.fail(`${jobLabel} include block has unexpected line before first item: ${line}`);
    }
    if (entryPropIndent === null && indent > itemIndent) {
      entryPropIndent = indent;
    }
    if (entryPropIndent !== null && indent === entryPropIndent) {
      const propMatch = YAML_KEY_LINE_PATTERN.exec(line);
      assert.ok(propMatch, `${jobLabel} include row has unrecognized property: ${line}`);
      assert.ok(
        !currentRow.has(propMatch[3]),
        `${jobLabel} include row has duplicate property: ${propMatch[3]}`,
      );
      currentRow.set(propMatch[3], unquoteYamlScalar(propMatch[4]));
    }
  }
  if (currentRow !== null) rows.push(currentRow);
  return rows;
}

function parseScalarListProperty(lines, keyName, jobLabel) {
  const keyIdx = lines.findIndex((line) => {
    const match = YAML_KEY_LINE_PATTERN.exec(line);
    return match && match[3] === keyName;
  });
  if (keyIdx < 0) return [];
  const keyMatch = YAML_KEY_LINE_PATTERN.exec(lines[keyIdx]);
  const keyIndent = LEADING_SPACES_PATTERN.exec(lines[keyIdx])[0].length;
  const inlineValue = stripYamlComment(keyMatch[4]);
  if (inlineValue.length > 0) {
    assert.ok(
      inlineValue.startsWith("[") && inlineValue.endsWith("]"),
      `${jobLabel} ${keyName} matrix must be a list: ${lines[keyIdx]}`,
    );
    return inlineValue
      .slice(1, -1)
      .split(LIST_SEPARATOR_PATTERN)
      .map(unquoteYamlScalar)
      .filter(Boolean);
  }
  const values = [];
  let itemIndent = null;
  for (let index = keyIdx + 1; index < lines.length; index += 1) {
    const line = lines[index];
    const indent = LEADING_SPACES_PATTERN.exec(line)[0].length;
    const itemMatch = YAML_LIST_ITEM_PATTERN.exec(line);
    if (itemMatch && (itemIndent === null ? indent >= keyIndent : indent === itemIndent)) {
      if (itemIndent === null) itemIndent = indent;
      values.push(unquoteYamlScalar(itemMatch[2]));
      continue;
    }
    if (indent <= keyIndent) break;
  }
  return values;
}

function splitJobSteps(block, jobLabel) {
  const stepsBlock = extractJobPropertyBlock(block, "steps");
  if (!stepsBlock) return [];
  const rawLines = stepsBlock.split("\n").slice(1);
  const stepsIndent = LEADING_SPACES_PATTERN.exec(stepsBlock.split("\n")[0])[0].length;

  let inBlockScalar = false;
  let blockScalarIndent = 0;
  let stepIndent = null;
  const rawSteps = [];
  let currentStep = null;

  for (const line of rawLines) {
    const trimmed = line.trim();
    const indent = LEADING_SPACES_PATTERN.exec(line)[0].length;
    if (inBlockScalar) {
      if (trimmed !== "" && indent <= blockScalarIndent) {
        inBlockScalar = false;
      } else {
        if (currentStep !== null) currentStep.push(line);
        continue;
      }
    }
    if (trimmed === "" || trimmed.startsWith("#")) {
      if (currentStep !== null) currentStep.push(line);
      continue;
    }

    const bareMatch = BARE_LIST_ITEM_PATTERN.exec(line);
    const openMatch = !bareMatch ? YAML_LIST_ITEM_OPEN_PATTERN.exec(line) : null;
    const isListItem = Boolean(openMatch || bareMatch);

    if (isListItem && (stepIndent === null ? indent >= stepsIndent : indent === stepIndent)) {
      if (stepIndent === null) stepIndent = indent;
      if (currentStep !== null) rawSteps.push(currentStep);
      currentStep = [line];
      const scalarMatch = BLOCK_SCALAR_HEADER_PATTERN.exec(line);
      if (scalarMatch) {
        inBlockScalar = true;
        blockScalarIndent = scalarMatch[1].length;
      }
      continue;
    }

    if (currentStep !== null) {
      currentStep.push(line);
      const scalarMatch = BLOCK_SCALAR_HEADER_PATTERN.exec(line);
      if (scalarMatch) {
        inBlockScalar = true;
        blockScalarIndent = scalarMatch[1].length;
      }
    }
  }
  if (currentStep !== null) rawSteps.push(currentStep);

  return rawSteps.map((stepRawLines) => {
    let id = null;
    let name = "";
    let hasName = false;
    let uses = null;
    let run = null;
    let shell = null;
    const conditions = [];
    let continueOnError = false;
    const withProps = new Map();
    const envProps = new Map();
    let stepPropIndent = null;
    let activeNestedMap = null;
    let nestedChildIndent = null;

    const resolveScalarValue = (rawVal, lineIndex, ownerIndent) => {
      const blockScalar = parseYamlBlockScalar(rawVal, stepRawLines, lineIndex, ownerIndent);
      if (blockScalar) {
        return blockScalar;
      }
      // Also fold valid YAML plain/quoted multiline scalar continuations indented past ownerIndent.
      const parts = [];
      const first = stripYamlComment(rawVal);
      if (first.length > 0) parts.push(first);
      let lastIndex = lineIndex;
      let pendingNewlines = 0;
      for (let next = lineIndex + 1; next < stepRawLines.length; next += 1) {
        const nextLine = stepRawLines[next];
        const nextTrimmed = nextLine.trim();
        if (nextTrimmed === "") {
          pendingNewlines += 1;
          continue;
        }
        if (nextTrimmed.startsWith("#")) break;
        const nextIndent = LEADING_SPACES_PATTERN.exec(nextLine)[0].length;
        if (nextIndent <= ownerIndent) break;
        const cleaned = stripYamlComment(nextLine);
        if (cleaned.length > 0) {
          if (parts.length > 0) {
            parts.push(pendingNewlines > 0 ? "\n".repeat(pendingNewlines) : " ");
          }
          parts.push(cleaned);
        }
        pendingNewlines = 0;
        lastIndex = next;
      }
      return { value: unquoteYamlScalar(parts.join("")), lastIndex };
    };

    const recordStepProp = (key, rawVal, line, lineIndex, ownerIndent) => {
      if (key === "with") {
        activeNestedMap = withProps;
        nestedChildIndent = null;
        return lineIndex;
      }
      if (key === "env") {
        activeNestedMap = envProps;
        nestedChildIndent = null;
        return lineIndex;
      }
      const { value, lastIndex } = resolveScalarValue(rawVal, lineIndex, ownerIndent);
      if (key === "id") {
        id = value;
      } else if (key === "name") {
        assert.ok(!hasName, `${jobLabel} step has duplicate name key: ${line}`);
        hasName = true;
        name = value;
      } else if (key === "if") {
        conditions.push(value);
      } else if (key === "continue-on-error") {
        continueOnError = true;
      } else if (key === "uses") {
        uses = value;
      } else if (key === "run") {
        run = value;
      } else if (key === "shell") {
        shell = value;
      }
      return lastIndex;
    };

    for (let index = 0; index < stepRawLines.length; index += 1) {
      const line = stepRawLines[index];
      const trimmed = line.trim();
      if (trimmed === "" || trimmed.startsWith("#")) continue;

      if (index === 0) {
        const bareMatch = BARE_LIST_ITEM_PATTERN.exec(line);
        if (bareMatch) continue;
        const openMatch = YAML_LIST_ITEM_OPEN_PATTERN.exec(line);
        if (openMatch) {
          stepPropIndent = openMatch[1].length;
          const propMatch = YAML_KEY_LINE_PATTERN.exec(openMatch[2]);
          assert.ok(propMatch, `${jobLabel} step has unrecognized property: ${line}`);
          index = recordStepProp(propMatch[3], propMatch[4], line, index, stepPropIndent);
        }
        continue;
      }

      const indent = LEADING_SPACES_PATTERN.exec(line)[0].length;
      if (stepPropIndent === null) {
        assert.ok(indent > stepIndent, `${jobLabel} step has invalid indentation: ${line}`);
        stepPropIndent = indent;
      }
      if (indent < stepPropIndent) {
        assert.fail(`${jobLabel} step has misaligned property indentation: ${line}`);
      }
      if (indent === stepPropIndent) {
        activeNestedMap = null;
        nestedChildIndent = null;
        const propMatch = YAML_KEY_LINE_PATTERN.exec(line);
        assert.ok(propMatch, `${jobLabel} step has unrecognized property: ${line}`);
        index = recordStepProp(propMatch[3], propMatch[4], line, index, stepPropIndent);
      } else if (activeNestedMap !== null) {
        if (nestedChildIndent === null) nestedChildIndent = indent;
        if (indent === nestedChildIndent) {
          const nestedMatch = YAML_KEY_LINE_PATTERN.exec(line);
          if (nestedMatch) {
            const resolved = resolveScalarValue(nestedMatch[4], index, nestedChildIndent);
            const propKey = activeNestedMap === withProps
              ? nestedMatch[3].toLowerCase()
              : nestedMatch[3];
            if (activeNestedMap === withProps) {
              assert.ok(
                !activeNestedMap.has(propKey),
                `${jobLabel} step has duplicate with input: ${nestedMatch[3]}`,
              );
            }
            activeNestedMap.set(propKey, resolved.value);
            index = resolved.lastIndex;
          }
        }
      } else {
        const nestedMatch = YAML_KEY_LINE_PATTERN.exec(line);
        if (nestedMatch) {
          const blockScalar = parseYamlBlockScalar(nestedMatch[4], stepRawLines, index, indent);
          if (blockScalar) index = blockScalar.lastIndex;
        }
      }
    }

    return {
      id,
      name,
      uses,
      run,
      shell,
      conditions,
      continueOnError,
      withProps,
      envProps,
    };
  });
}

function parseGatewayModesStepCondition(expr) {
  const match = GATEWAY_MODES_IF_PATTERN.exec(expr);
  if (!match) return undefined;
  const modeClause = match[1];
  if (!modeClause) return null;
  const modes = [...modeClause.matchAll(GATEWAY_MODE_LITERAL_PATTERN)].map((item) => item[1]);
  if (modes.length === 0 || new Set(modes).size !== modes.length) return undefined;
  return modes;
}

function assertAllowedQualificationStepCondition(jobLabel, step, context) {
  assert.equal(
    step.conditions.length,
    1,
    `${jobLabel} step "${step.name || "(unnamed)"}" must not define multiple if: conditions`,
  );
  const expr = step.conditions[0];
  if (FAILURE_IF_PATTERN.test(expr)) {
    assert.match(
      step.name,
      FAILURE_STEP_NAME_PATTERN,
      `${jobLabel} step "${step.name || "(unnamed)"}" has disallowed step condition: ${expr}`,
    );
    return;
  }
  if (ALWAYS_IF_PATTERN.test(expr)) {
    assert.equal(
      step.name,
      "Tear the stack down",
      `${jobLabel} step "${step.name || "(unnamed)"}" has disallowed step condition: ${expr}`,
    );
    return;
  }
  if (SCHEMA_HASH_IF_PATTERN.test(expr)) {
    assert.equal(
      step.name,
      "Hash the hosted schema producer export",
      `${jobLabel} step "${step.name || "(unnamed)"}" has disallowed step condition: ${expr}`,
    );
    return;
  }
  if (SCHEMA_UPLOAD_IF_PATTERN.test(expr)) {
    assert.equal(
      step.name,
      "Upload the hosted schema producer export",
      `${jobLabel} step "${step.name || "(unnamed)"}" has disallowed step condition: ${expr}`,
    );
    return;
  }
  if (jobLabel.startsWith("Gateway Modes (")) {
    assert.ok(
      GATEWAY_MODES_EXPECTED_STEPS.has(step.name),
      `${jobLabel} step "${step.name || "(unnamed)"}" has disallowed step condition: ${expr}`,
    );
    const expectedModes = GATEWAY_MODES_EXPECTED_STEPS.get(step.name);
    const actualModes = parseGatewayModesStepCondition(expr);
    assert.notEqual(
      actualModes,
      undefined,
      `${jobLabel} step "${step.name}" has invalid Gateway Modes condition: ${expr}`,
    );
    if (expectedModes === null) {
      assert.equal(
        actualModes,
        null,
        `${jobLabel} step "${step.name}" must run for every Gateway Mode once up`,
      );
    } else {
      assert.ok(
        Array.isArray(actualModes),
        `${jobLabel} step "${step.name}" must bind to its expected Gateway Modes`,
      );
      for (const mode of actualModes) {
        assert.ok(
          context.declaredModes.includes(mode),
          `${jobLabel} step "${step.name}" references undeclared matrix mode: ${mode}`,
        );
      }
      assert.deepEqual(
        [...actualModes].sort(),
        [...expectedModes].sort(),
        `${jobLabel} step "${step.name}" must match its expected Gateway Modes`,
      );
    }
    return;
  }
  assert.fail(
    `${jobLabel} step "${step.name || "(unnamed)"}" has disallowed step condition: ${expr}`,
  );
}

function assertSafeQualificationSteps(block, jobLabel, context = {}) {
  const steps = splitJobSteps(block, jobLabel);
  const seenGatewaySteps = new Map();
  const isGatewayModes = jobLabel.startsWith("Gateway Modes (");
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];
    assert.equal(
      step.continueOnError,
      false,
      `${jobLabel} step "${step.name || "(unnamed)"}" must not use continue-on-error`,
    );
    if (step.uses?.toLowerCase().startsWith("actions/checkout@")) {
      assert.equal(
        step.withProps.has("ref"),
        false,
        `${jobLabel} checkout must test the workflow commit, not override ref`,
      );
      assert.equal(
        step.withProps.has("repository"),
        false,
        `${jobLabel} checkout must test this repository, not override repository`,
      );
    }
    if (step.conditions.length > 0) {
      assertAllowedQualificationStepCondition(jobLabel, step, context);
    } else if (isGatewayModes && GATEWAY_MODES_EXPECTED_STEPS.has(step.name)) {
      assert.fail(
        `${jobLabel} step "${step.name}" must keep its !cancelled() && steps.up.outcome == 'success' condition`,
      );
    }
    if (GATEWAY_MODES_EXPECTED_STEPS.has(step.name)) {
      seenGatewaySteps.set(step.name, index);
    }
  }
  if (isGatewayModes) {
    const upStepIndex = steps.findIndex((step) => step.id === "up");
    assert.ok(upStepIndex >= 0, `${jobLabel} must define an unconditional startup step with id: up`);
    assert.deepEqual(
      steps[upStepIndex].conditions,
      [],
      `${jobLabel} startup step (id: up) must run unconditionally`,
    );
    for (const expectedName of GATEWAY_MODES_EXPECTED_STEPS.keys()) {
      const verifyIndex = seenGatewaySteps.get(expectedName);
      assert.ok(
        verifyIndex !== undefined,
        `${jobLabel} is missing required verification step: ${expectedName}`,
      );
      assert.ok(
        upStepIndex < verifyIndex,
        `${jobLabel} startup step (id: up) must run before ${expectedName}`,
      );
    }
  }
  if (jobLabel === "Starter Production Profile") {
    const configureIdx = steps.findIndex(
      (step) => nonEmptyShellLines(step.run ?? "").join("\n") === "e2e/production-smoke/run.sh configure",
    );
    const upIdx = steps.findIndex(
      (step) => nonEmptyShellLines(step.run ?? "").join("\n") === "e2e/production-smoke/run.sh up",
    );
    const verifyIdx = steps.findIndex(
      (step) => nonEmptyShellLines(step.run ?? "").join("\n") === "e2e/production-smoke/run.sh verify",
    );
    assert.ok(configureIdx >= 0, "Starter Production Profile must run e2e/production-smoke/run.sh configure");
    assert.ok(upIdx > configureIdx, "Starter Production Profile must run e2e/production-smoke/run.sh up");
    assert.ok(verifyIdx > upIdx, "Starter Production Profile must run e2e/production-smoke/run.sh verify");
    for (const stepIndex of [configureIdx, upIdx, verifyIdx]) {
      assert.deepEqual(
        steps[stepIndex].conditions,
        [],
        `Starter Production Profile step "${steps[stepIndex].name}" must run unconditionally`,
      );
      assert.equal(
        steps[stepIndex].shell,
        null,
        `Starter Production Profile step "${steps[stepIndex].name}" must use default fail-fast shell`,
      );
    }
  }
}

function readDeclaredNodeFloors() {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const range = pkg?.engines?.node ?? "";
  const floors = new Map();
  for (const match of range.matchAll(ENGINE_NODE_FLOOR_PATTERN)) {
    floors.set(match[1], `${match[1]}.${match[2]}`);
  }
  assert.ok(floors.size > 0, `package.json engines.node must declare supported Node floors: ${range}`);
  return floors;
}

function expandWorkflowJobNames(workflow) {
  const declaredNodeFloors = readDeclaredNodeFloors();
  const jobBlocks = splitWorkflowJobs(workflow);
  const expandedToJob = new Map();
  for (const [id, block] of jobBlocks) {
    const name = getJobScalarProperty(block, "name");
    if (!name) continue;
    const strategyText = structuralYamlLines(extractJobPropertyBlock(block, "strategy")).join("\n");
    const { hasMatrix, directKeys, matrixLines } = parseMatrixBlock(strategyText, name);
    let expanded;
    let context = {};
    if (name === "Quality Gate (Node ${{ matrix.node }})") {
      assert.deepEqual(directKeys, ["include"], "Quality Gate matrix must only define include:");
      const rows = parseIncludeRows(matrixLines, name);
      const steps = splitJobSteps(block, name);
      const setupNodeIndices = [];
      for (let index = 0; index < steps.length; index += 1) {
        const step = steps[index];
        if (step.uses?.toLowerCase().startsWith("actions/setup-node@")) {
          setupNodeIndices.push(index);
          assert.equal(
            step.withProps.get("node-version"),
            "${{ matrix.node-version }}",
            "Quality Gate Setup Node.js must install matrix.node-version",
          );
        }
      }
      assert.ok(setupNodeIndices.length >= 1, "Quality Gate must run actions/setup-node");
      const firstSetupNodeIdx = setupNodeIndices[0];
      for (const requiredCmd of QUALITY_REQUIRED_COMMANDS) {
        const cmdIdx = steps.findIndex(
          (step) => step.run !== null && nonEmptyShellLines(step.run).join("\n") === requiredCmd,
        );
        assert.ok(cmdIdx >= 0, `Quality Gate must run standalone ${requiredCmd}`);
        assert.equal(
          steps[cmdIdx].shell,
          null,
          `Quality Gate step running ${requiredCmd} must use default fail-fast bash shell`,
        );
        assert.ok(
          firstSetupNodeIdx < cmdIdx,
          `Quality Gate Setup Node.js must run before ${requiredCmd}`,
        );
      }
      expanded = rows.map((row) => {
        const node = row.get("node") ?? "";
        const nodeVersion = row.get("node-version") ?? "";
        assert.match(node, NODE_MAJOR_PATTERN, `Quality Gate include row must declare a numeric node major: ${node}`);
        const expectedFloor = declaredNodeFloors.get(node);
        assert.ok(
          expectedFloor,
          `Quality Gate Node ${node} row has no matching floor in package.json engines.node`,
        );
        assert.equal(
          nodeVersion,
          expectedFloor,
          `Quality Gate Node ${node} row must test package.json floor ${expectedFloor}, not ${nodeVersion || "(missing)"}`,
        );
        return `Quality Gate (Node ${node})`;
      });
    } else if (name === "Container Gate (${{ matrix.platform }})") {
      assert.deepEqual(directKeys, ["include"], "Container Gate matrix must only define include:");
      const rows = parseIncludeRows(matrixLines, name);
      const steps = splitJobSteps(block, name);
      const setupQemuIndices = [];
      for (let index = 0; index < steps.length; index += 1) {
        const step = steps[index];
        if (step.uses?.toLowerCase().startsWith("docker/setup-qemu-action@")) {
          setupQemuIndices.push(index);
          assert.equal(
            step.withProps.get("platforms"),
            "${{ matrix.arch_dir }}",
            "Container Gate QEMU setup must configure matrix.arch_dir",
          );
        }
      }
      assert.ok(setupQemuIndices.length >= 1, "Container Gate must run docker/setup-qemu-action");
      const firstSetupQemuIdx = setupQemuIndices[0];
      const dockerBuildEntries = [];
      for (let index = 0; index < steps.length; index += 1) {
        const step = steps[index];
        if (step.run === null) continue;
        for (const cmd of splitSimpleShellCommands(step.run)) {
          const words = tokenizeShellWords(cmd);
          const argStart = findDockerBuildArgStart(words);
          if (argStart >= 0) {
            dockerBuildEntries.push({ stepIndex: index, cmd, words, argStart });
          }
        }
      }
      assert.ok(dockerBuildEntries.length >= 1, "Container Gate must build the container image");
      for (const { stepIndex, cmd, words, argStart } of dockerBuildEntries) {
        assert.ok(
          firstSetupQemuIdx < stepIndex,
          "Container Gate QEMU setup must run before docker build",
        );
        const platforms = extractDockerBuildPlatforms(words, argStart);
        assert.ok(
          platforms.length >= 1 && platforms.every((value) => MATRIX_PLATFORM_EXPR_PATTERN.test(value)),
          `Container Gate docker build must pass --platform matrix.platform: ${cmd}`,
        );
      }
      expanded = rows.map((row) => {
        const platform = row.get("platform") ?? "";
        const archDir = row.get("arch_dir") ?? "";
        const platformMatch = LINUX_PLATFORM_PATTERN.exec(platform);
        assert.ok(platformMatch, `Container Gate include row must declare linux/<arch>, not ${platform}`);
        assert.equal(
          archDir,
          platformMatch[1],
          `Container Gate ${platform} row must use arch_dir=${platformMatch[1]}, not ${archDir || "(missing)"}`,
        );
        return `Container Gate (${platform})`;
      });
    } else if (name === "Gateway Modes (${{ matrix.mode }})") {
      assert.deepEqual(directKeys, ["mode"], "Gateway Modes matrix must only define mode:");
      const modes = parseScalarListProperty(matrixLines, "mode", name);
      context = { declaredModes: modes };
      expanded = modes.map((mode) => `Gateway Modes (${mode})`);
    } else if (name === "Critical Journeys (${{ matrix.browser }})") {
      assert.deepEqual(directKeys, ["browser"], "Critical Journeys matrix must only define browser:");
      const browsers = parseScalarListProperty(matrixLines, "browser", name);
      const steps = splitJobSteps(block, name);
      const installIdx = steps.findIndex((step) => step.name === "Install the browser");
      assert.ok(installIdx >= 0, "Critical Journeys browser matrix must install matrix.browser");
      assert.deepEqual(
        steps[installIdx].conditions,
        [],
        "Critical Journeys Install the browser step must run unconditionally",
      );
      const installWords = tokenizeShellWords(nonEmptyShellLines(steps[installIdx].run ?? "").join("\n"));
      assert.deepEqual(
        installWords,
        ["npx", "playwright", "install", "--with-deps", "${{ matrix.browser }}"],
        "Critical Journeys Install the browser step must install ${{ matrix.browser }}",
      );
      const runIdx = steps.findIndex((step) => step.name === "Run the critical journeys");
      assert.ok(runIdx > installIdx, "Critical Journeys must run journeys after installing matrix.browser");
      assert.deepEqual(
        steps[runIdx].conditions,
        [],
        "Critical Journeys Run the critical journeys step must run unconditionally",
      );
      assert.equal(
        steps[runIdx].envProps.get("FERRUM_E2E_BROWSER"),
        "${{ matrix.browser }}",
        "Critical Journeys must pass FERRUM_E2E_BROWSER=${{ matrix.browser }}",
      );
      assert.deepEqual(
        nonEmptyShellLines(steps[runIdx].run ?? ""),
        ["npm run e2e"],
        "Critical Journeys must run npm run e2e",
      );
      expanded = browsers.map((browser) => `Critical Journeys (${browser})`);
    } else {
      if (QUALIFICATION_JOBS.includes(name) || id === "qualification-source") {
        assert.equal(hasMatrix, false, `${name} must not define an unsupported matrix`);
      }
      expanded = [name];
    }
    for (const expandedName of expanded) {
      assert.ok(
        !expandedToJob.has(expandedName),
        `duplicate workflow job name: ${expandedName}`,
      );
      expandedToJob.set(expandedName, { id, block, context });
    }
  }
  return expandedToJob;
}

function assertHasWorkflowCallTrigger(workflowHeader) {
  const lines = structuralYamlLines(workflowHeader);
  const onIdx = lines.findIndex((line) => {
    const indent = LEADING_SPACES_PATTERN.exec(line)[0].length;
    if (indent !== 0) return false;
    const match = YAML_KEY_LINE_PATTERN.exec(line);
    return Boolean(match && match[3] === "on");
  });
  assert.ok(onIdx >= 0, "ci.yml must define an on: trigger section");
  const onMatch = YAML_KEY_LINE_PATTERN.exec(lines[onIdx]);
  const inlineValue = stripYamlComment(onMatch[4]);
  if (inlineValue.length > 0) {
    const events = inlineValue.startsWith("[") && inlineValue.endsWith("]")
      ? inlineValue.slice(1, -1).split(LIST_SEPARATOR_PATTERN).map(unquoteYamlScalar)
      : [unquoteYamlScalar(inlineValue)];
    assert.ok(events.includes("workflow_call"), "ci.yml must be callable from release.yml");
    return;
  }
  let childIndent = null;
  for (let index = onIdx + 1; index < lines.length; index += 1) {
    const line = lines[index];
    const indent = LEADING_SPACES_PATTERN.exec(line)[0].length;
    if (indent === 0) break;
    if (childIndent === null) childIndent = indent;
    if (indent !== childIndent) continue;
    const itemMatch = YAML_LIST_ITEM_PATTERN.exec(line);
    if (itemMatch && unquoteYamlScalar(itemMatch[2]) === "workflow_call") return;
    const keyMatch = YAML_KEY_LINE_PATTERN.exec(line);
    if (keyMatch && keyMatch[3] === "workflow_call") return;
  }
  assert.fail("ci.yml must be callable from release.yml");
}

function assertCiQualificationGates(workflow) {
  const jobsHeader = workflow.indexOf("\njobs:\n");
  assert.ok(jobsHeader >= 0, "ci.yml must have a jobs: section");
  const workflowHeader = workflow.slice(0, jobsHeader);
  assertNoObfuscatedYaml(workflowHeader, "ci.yml header");
  assert.doesNotMatch(
    structuralYamlLines(workflowHeader).join("\n"),
    WORKFLOW_DEFAULTS_PATTERN,
    "ci.yml must not override default fail-fast shell with workflow defaults:",
  );
  assertHasWorkflowCallTrigger(workflowHeader);
  const jobBlocks = splitWorkflowJobs(workflow);
  const qualificationSource = jobBlocks.get("qualification-source");
  assert.ok(qualificationSource, "qualification-source job is missing from .github/workflows/ci.yml");
  assertNoObfuscatedYaml(qualificationSource, "qualification-source");
  const sourceName = getJobScalarProperty(qualificationSource, "name") ?? "";
  assert.ok(sourceName.startsWith("Qualification Source ("), "Qualification Source name is missing");
  assert.doesNotMatch(
    structuralYamlLines(qualificationSource).join("\n"),
    ANY_IF_OR_CONTINUE_PATTERN,
    "Qualification Source and its steps must not be conditional or continue-on-error",
  );
  assertSafeQualificationSteps(qualificationSource, "qualification-source");

  const expandedToJob = expandWorkflowJobNames(workflow);
  const requiredJobIds = new Set(["qualification-source"]);
  for (const jobName of QUALIFICATION_JOBS) {
    const found = expandedToJob.get(jobName);
    assert.ok(found, `${jobName} is not a job in .github/workflows/ci.yml`);
    assertNoObfuscatedYaml(found.block, jobName);
    assert.equal(
      hasJobLevelConditionOrContinue(found.block),
      false,
      `${jobName} must not be conditional or continue-on-error on workflow_call`,
    );
    assert.equal(
      jobProperties(found.block).entries.some((item) => item.key === "defaults"),
      false,
      `${jobName} must not override default fail-fast shell with job defaults:`,
    );
    const strategyText = structuralYamlLines(extractJobPropertyBlock(found.block, "strategy")).join("\n");
    assert.doesNotMatch(
      strategyText,
      MATRIX_EXCLUDE_PATTERN,
      `${jobName} must not exclude matrix legs`,
    );
    assertSafeQualificationSteps(found.block, jobName, found.context);
    requiredJobIds.add(found.id);
  }

  // Every transitive prerequisite job of Qualification Source or a qualification job must also
  // run unconditionally on workflow_call and must not bypass verification steps.
  const queue = [...requiredJobIds];
  while (queue.length > 0) {
    const jobId = queue.shift();
    const block = jobBlocks.get(jobId);
    for (const dep of parseJobNeeds(block)) {
      if (requiredJobIds.has(dep)) continue;
      const depBlock = jobBlocks.get(dep);
      assert.ok(depBlock, `prerequisite job ${dep} (needed by ${jobId}) is missing from ci.yml`);
      assertNoObfuscatedYaml(depBlock, `prerequisite job ${dep}`);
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
  const jobsHeader = releaseWorkflow.indexOf("\njobs:\n");
  assert.ok(jobsHeader >= 0, "release.yml must have a jobs: section");
  const workflowHeader = releaseWorkflow.slice(0, jobsHeader);
  assertNoObfuscatedYaml(workflowHeader, "release.yml header");
  assert.doesNotMatch(
    structuralYamlLines(workflowHeader).join("\n"),
    WORKFLOW_DEFAULTS_PATTERN,
    "release.yml must not override default fail-fast shell with workflow defaults:",
  );

  const jobs = splitWorkflowJobs(releaseWorkflow);
  const releaseMetadata = jobs.get("release-metadata");
  const qualityGates = jobs.get("quality-gates");
  const verifyGates = jobs.get("verify-qualification-gates");
  const docker = jobs.get("docker");
  const manifest = jobs.get("docker-manifest");
  const createRelease = jobs.get("create-release");

  assert.ok(releaseMetadata, "release.yml must define release-metadata");
  assert.ok(qualityGates, "release.yml must define quality-gates");
  assert.ok(verifyGates, "release.yml must define verify-qualification-gates");
  assert.ok(docker, "release.yml must define docker");
  assert.ok(manifest, "release.yml must define docker-manifest");
  assert.ok(createRelease, "release.yml must define create-release");

  for (const [name, block] of [
    ["release-metadata", releaseMetadata],
    ["quality-gates", qualityGates],
    ["verify-qualification-gates", verifyGates],
    ["docker", docker],
    ["docker-manifest", manifest],
    ["create-release", createRelease],
  ]) {
    assertNoObfuscatedYaml(block, name);
    assert.equal(
      hasJobLevelConditionOrContinue(block),
      false,
      `${name} must not override gate failures with if: or continue-on-error:`,
    );
    assert.equal(
      jobProperties(block).entries.some((item) => item.key === "defaults"),
      false,
      `${name} must not override default fail-fast shell with job defaults:`,
    );
  }

  assert.equal(getJobScalarProperty(qualityGates, "name"), QUALIFICATION_CALLER_JOB);
  assert.equal(getJobScalarProperty(qualityGates, "uses"), "./.github/workflows/ci.yml");
  assert.deepEqual(parseJobNeeds(verifyGates), ["quality-gates", "release-metadata"]);
  const verifyPerms = extractJobPropertyBlock(verifyGates, "permissions");
  assert.match(verifyPerms, /\bactions:\s*read\b/);
  assert.match(verifyPerms, /\bcontents:\s*read\b/);
  assert.doesNotMatch(verifyPerms, /\bwrite\b/);
  assert.deepEqual(parseJobNeeds(docker), ["verify-qualification-gates", "release-metadata"]);
  assert.deepEqual(parseJobNeeds(manifest), ["docker", "release-metadata"]);
  assert.deepEqual(parseJobNeeds(createRelease), ["docker-manifest", "release-metadata"]);

  for (const [name, block] of [
    ["release-metadata", releaseMetadata],
    ["verify-qualification-gates", verifyGates],
    ["docker", docker],
    ["docker-manifest", manifest],
    ["create-release", createRelease],
  ]) {
    for (const step of splitJobSteps(block, name)) {
      assert.equal(
        step.continueOnError,
        false,
        `${name} step "${step.name || "(unnamed)"}" must not use continue-on-error`,
      );
      if (step.uses?.toLowerCase().startsWith("actions/checkout@")) {
        assert.equal(
          step.withProps.has("ref"),
          false,
          `${name} checkout must test the tagged commit, not override ref`,
        );
        assert.equal(
          step.withProps.has("repository"),
          false,
          `${name} checkout must test this repository, not override repository`,
        );
      }
    }
  }

  const verifySteps = splitJobSteps(verifyGates, "verify-qualification-gates");
  const verifyGateStep = verifySteps.find(
    (step) => step.name === "Require every qualification job to have succeeded in this release run",
  );
  assert.ok(verifyGateStep, "verify-qualification-gates must verify every required qualification job");
  assert.deepEqual(
    verifyGateStep.conditions,
    [],
    "verify-qualification-gates step must run unconditionally",
  );
  assert.equal(
    verifyGateStep.shell,
    null,
    "verify-qualification-gates step must use default fail-fast bash shell",
  );
  assert.deepEqual(
    nonEmptyShellLines(verifyGateStep.run ?? ""),
    ["node scripts/hosted-qualification.mjs verify-current-run"],
    "verify-qualification-gates must invoke standalone hosted-qualification.mjs verify-current-run",
  );
  assert.equal(
    verifyGateStep.envProps.get("RELEASE_TAG"),
    "${{ needs.release-metadata.outputs.tag }}",
    "verify-qualification-gates must pass validated RELEASE_TAG from release-metadata",
  );

  const metadataSteps = splitJobSteps(releaseMetadata, "release-metadata");
  const pairingStep = metadataSteps.find(
    (step) => step.name === "Require the supported pairing and release notes for this version",
  );
  assert.ok(pairingStep, "release-metadata must validate the supported pairing and release notes");
  assert.deepEqual(
    pairingStep.conditions,
    [],
    "release-metadata pairing readiness step must run unconditionally",
  );
  assert.equal(
    pairingStep.shell,
    null,
    "release-metadata pairing step must use default fail-fast bash shell",
  );
  const pairingLines = nonEmptyShellLines(pairingStep.run ?? "");
  assert.equal(
    pairingLines[0],
    "node scripts/supported-pairing.mjs release-ready",
    "release-metadata pairing step must run standalone supported-pairing.mjs release-ready as its first command",
  );

  const manifestSteps = splitJobSteps(manifest, "docker-manifest");
  const orderStepIndex = manifestSteps.findIndex(
    (step) => step.name === "Wait for earlier release runs",
  );
  assert.ok(orderStepIndex >= 0, "docker-manifest must run Wait for earlier release runs");
  const orderStep = manifestSteps[orderStepIndex];
  assert.deepEqual(
    orderStep.conditions,
    [],
    "Wait for earlier release runs must run unconditionally",
  );
  assert.equal(
    orderStep.continueOnError,
    false,
    "Wait for earlier release runs must stop publication on failure",
  );
  assert.equal(
    orderStep.shell,
    null,
    "Wait for earlier release runs must use default fail-fast bash shell",
  );
  assert.deepEqual(
    nonEmptyShellLines(orderStep.run ?? ""),
    ["node scripts/release-run-order.mjs wait"],
    "Wait for earlier release runs must invoke standalone release-run-order.mjs wait",
  );
  for (const publishStepName of [
    "Log in to GitHub Container Registry",
    "Log in to Docker Hub",
    "Create and push multi-arch manifest (Docker Hub)",
    "Create and push multi-arch manifest (GHCR)",
  ]) {
    const publishIdx = manifestSteps.findIndex((step) => step.name === publishStepName);
    assert.ok(
      publishIdx > orderStepIndex,
      `Wait for earlier release runs must execute before ${publishStepName}`,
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

    // Valid YAML formatting variants accepted by actionlint must also pass qualification:
    // quoted dependency in a block `needs` list, indentless `include:` sequence, and varied dash spacing.
    const quotedBlockNeeds = workflow.replace("    needs: image\n", "    needs:\n      - 'image'\n");
    assert.notEqual(quotedBlockNeeds, workflow);
    assert.doesNotThrow(() => assertCiQualificationGates(quotedBlockNeeds));

    const indentlessInclude = workflow.replace(
      /( {8}include:\n) {10}(- node: 22\n) {12}(node-version: \d+\.\d+\.\d+\n) {10}(- node: 24\n) {12}(node-version: \d+\.\d+\.\d+\n)/,
      "$1        $2          $3        $4          $5",
    );
    assert.notEqual(indentlessInclude, workflow);
    assert.doesNotThrow(() => assertCiQualificationGates(indentlessInclude));

    const variedIncludeDashSpacing = workflow.replace(
      /( {10})- (node: 24\n) {12}(node-version: \d+\.\d+\.\d+\n)/,
      "$1-   $2              $3",
    );
    assert.notEqual(variedIncludeDashSpacing, workflow);
    assert.doesNotThrow(() => assertCiQualificationGates(variedIncludeDashSpacing));

    // A comment after a standalone step dash and a folded-scalar `if:` condition are valid YAML.
    const commentedBareStepDash = workflow.replace(
      "      - name: Lint with zero warnings\n",
      "      - # standalone dash comment\n        name: Lint with zero warnings\n",
    );
    assert.notEqual(commentedBareStepDash, workflow);
    assert.doesNotThrow(() => assertCiQualificationGates(commentedBareStepDash));

    const foldedGatewayCondition = workflow.replace(
      "        if: ${{ !cancelled() && steps.up.outcome == 'success' && matrix.mode == 'cp-dp' }}\n",
      "        if: >-\n          ${{ !cancelled() && steps.up.outcome == 'success'\n          && matrix.mode == 'cp-dp' }}\n",
    );
    assert.notEqual(foldedGatewayCondition, workflow);
    assert.doesNotThrow(() => assertCiQualificationGates(foldedGatewayCondition));

    const multilinePlainExprCondition = workflow.replace(
      "        if: ${{ !cancelled() && steps.up.outcome == 'success' }}\n",
      "        if: ${{ !cancelled()\n          && steps.up.outcome == 'success' }}\n",
    );
    assert.notEqual(multilinePlainExprCondition, workflow);
    assert.doesNotThrow(() => assertCiQualificationGates(multilinePlainExprCondition));

    const commentedWorkflowCall = workflow.replace(
      "  workflow_call:\n",
      "  workflow_call: # Reused by Release\n",
    );
    assert.notEqual(commentedWorkflowCall, workflow);
    assert.doesNotThrow(() => assertCiQualificationGates(commentedWorkflowCall));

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

    // Changing the Node 24 row away from package.json's declared floor or hardcoding Setup Node.js must fail closed.
    const mismatchedNode24Runtime = workflow.replace(
      /( {10}- node: 24\n {12}node-version: )\d+\.\d+\.\d+\n/,
      "$122.22.2\n",
    );
    assert.notEqual(mismatchedNode24Runtime, workflow);
    assert.throws(
      () => assertCiQualificationGates(mismatchedNode24Runtime),
      /Quality Gate Node 24 row must test package\.json floor/,
    );

    const driftedNode24Patch = workflow.replace(
      /( {10}- node: 24\n {12}node-version: )(\d+\.\d+\.)(\d+)\n/,
      (_, prefix, majorMinor, patch) => `${prefix}${majorMinor}${Number(patch) + 1}\n`,
    );
    assert.notEqual(driftedNode24Patch, workflow);
    assert.throws(
      () => assertCiQualificationGates(driftedNode24Patch),
      /Quality Gate Node 24 row must test package\.json floor/,
    );

    const hardcodedSetupNode = workflow.replace(
      "          node-version: ${{ matrix.node-version }}\n",
      "          node-version: 22.22.2\n",
    );
    assert.notEqual(hardcodedSetupNode, workflow);
    assert.throws(
      () => assertCiQualificationGates(hardcodedSetupNode),
      /Quality Gate Setup Node\.js must install matrix\.node-version/,
    );

    const secondOverrideSetupNode = workflow.replace(
      "      - name: Install locked dependencies\n",
      "      - name: Override Node.js\n        uses: Actions/Setup-Node@v7\n        with:\n          node-version: 22.22.2\n\n      - name: Install locked dependencies\n",
    );
    assert.notEqual(secondOverrideSetupNode, workflow);
    assert.throws(
      () => assertCiQualificationGates(secondOverrideSetupNode),
      /Quality Gate Setup Node\.js must install matrix\.node-version/,
    );

    const setupNodeAfterTests = workflow.replace(
      /( {6}- name: Setup Node\.js\n(?: {8}[^\n]*\n)+)\n( {6}- name: Install locked dependencies\n {8}run: npm ci\n)/,
      "$2\n$1",
    );
    assert.notEqual(setupNodeAfterTests, workflow);
    assert.throws(
      () => assertCiQualificationGates(setupNodeAfterTests),
      /Quality Gate Setup Node\.js must run before npm ci/,
    );

    const ignoredLintFailure = workflow.replace(
      "        run: npm run lint -- --max-warnings 0\n",
      "        run: npm run lint -- --max-warnings 0 || true\n",
    );
    assert.notEqual(ignoredLintFailure, workflow);
    assert.throws(
      () => assertCiQualificationGates(ignoredLintFailure),
      /Quality Gate must run standalone npm run lint -- --max-warnings 0/,
    );

    const hardcodedContainerPlatform = workflow.replace(
      '            --platform "${{ matrix.platform }}" \\\n',
      '            --platform "linux/amd64" \\\n',
    );
    assert.notEqual(hardcodedContainerPlatform, workflow);
    assert.throws(
      () => assertCiQualificationGates(hardcodedContainerPlatform),
      /Container Gate docker build must pass --platform matrix\.platform/,
    );

    const logFakesContainerPlatform = workflow.replace(
      '          docker build \\\n            --platform "${{ matrix.platform }}" \\\n',
      '          echo \'--platform "${{ matrix.platform }}"\' && docker build --platform linux/amd64 \\\n',
    );
    assert.notEqual(logFakesContainerPlatform, workflow);
    assert.throws(
      () => assertCiQualificationGates(logFakesContainerPlatform),
      /Container Gate docker build must pass --platform matrix\.platform/,
    );

    const secondBuildxWrongPlatform = workflow.replace(
      '          docker save --output /tmp/ferrum-foundry-image.tar ferrum-foundry:ci\n',
      '          docker buildx build --platform linux/amd64 --tag ferrum-foundry:ci .\n          docker save --output /tmp/ferrum-foundry-image.tar ferrum-foundry:ci\n',
    );
    assert.notEqual(secondBuildxWrongPlatform, workflow);
    assert.throws(
      () => assertCiQualificationGates(secondBuildxWrongPlatform),
      /Container Gate docker build must pass --platform matrix\.platform/,
    );

    const wrappedBuildWrongPlatform = workflow.replace(
      '          docker save --output /tmp/ferrum-foundry-image.tar ferrum-foundry:ci\n',
      '          time docker build --platform linux/amd64 --tag ferrum-foundry:ci .\n          docker save --output /tmp/ferrum-foundry-image.tar ferrum-foundry:ci\n',
    );
    assert.notEqual(wrappedBuildWrongPlatform, workflow);
    assert.throws(
      () => assertCiQualificationGates(wrappedBuildWrongPlatform),
      /Container Gate docker build must pass --platform matrix\.platform/,
    );

    const renamedGatewayUpId = workflow.replace("        id: up\n", "        id: started\n");
    assert.notEqual(renamedGatewayUpId, workflow);
    assert.throws(
      () => assertCiQualificationGates(renamedGatewayUpId),
      /must define an unconditional startup step with id: up/,
    );

    const hardcodedBrowserInstall = workflow.replace(
      '        run: npx playwright install --with-deps "${{ matrix.browser }}"\n',
      '        run: npx playwright install --with-deps chromium\n',
    );
    assert.notEqual(hardcodedBrowserInstall, workflow);
    assert.throws(
      () => assertCiQualificationGates(hardcodedBrowserInstall),
      /Critical Journeys Install the browser step must install \$\{\{ matrix\.browser \}\}/,
    );

    const hardcodedBrowserEnv = workflow.replace(
      "          FERRUM_E2E_BROWSER: ${{ matrix.browser }}\n",
      "          FERRUM_E2E_BROWSER: chromium\n",
    );
    assert.notEqual(hardcodedBrowserEnv, workflow);
    assert.throws(
      () => assertCiQualificationGates(hardcodedBrowserEnv),
      /Critical Journeys must pass FERRUM_E2E_BROWSER=\$\{\{ matrix\.browser \}\}/,
    );

    const smokeLogsInsteadOfVerify = workflow.replace(
      "        run: e2e/production-smoke/run.sh verify\n",
      "        run: e2e/production-smoke/run.sh logs\n",
    );
    assert.notEqual(smokeLogsInsteadOfVerify, workflow);
    assert.throws(
      () => assertCiQualificationGates(smokeLogsInsteadOfVerify),
      /Starter Production Profile must run e2e\/production-smoke\/run\.sh verify/,
    );

    for (const refKey of ["ref", "Ref"]) {
      const gatewayCheckoutOverrideRef = workflow.replace(
        "  gateway-contract:\n    name: Pinned Gateway Contract\n    runs-on: ubuntu-26.04\n    steps:\n      - uses: actions/checkout@",
        `  gateway-contract:\n    name: Pinned Gateway Contract\n    runs-on: ubuntu-26.04\n    steps:\n      - with:\n          ${refKey}: refs/heads/main\n        uses: actions/checkout@`,
      );
      assert.notEqual(gatewayCheckoutOverrideRef, workflow);
      assert.throws(
        () => assertCiQualificationGates(gatewayCheckoutOverrideRef),
        /Pinned Gateway Contract checkout must test the workflow commit, not override ref/,
      );
    }

    // A nested `node: 24` under the Node 22 include row cannot impersonate a missing Node 24 leg.
    const nestedFakeNode24 = workflow.replace(
      / {10}- node: 24\n {12}node-version: \d+\.\d+\.\d+\n/,
      "            labels:\n              - node: 24\n",
    );
    assert.notEqual(nestedFakeNode24, workflow);
    assert.throws(
      () => assertCiQualificationGates(nestedFakeNode24),
      /Quality Gate \(Node 24\)/,
    );

    // A dynamic expression matrix on a qualification job must fail closed.
    const dynamicMatrix = workflow.replace(
      "    name: Starter Production Profile\n",
      "    name: Starter Production Profile\n    strategy:\n      matrix: ${{ fromJSON('{\"variant\":[\"a\",\"b\"]}') }}\n",
    );
    assert.notEqual(dynamicMatrix, workflow);
    assert.throws(
      () => assertCiQualificationGates(dynamicMatrix),
      /must be a static block mapping/,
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
        /must only define browser|must not exclude matrix legs|quoted YAML keys/,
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

    // Gateway Modes step predicates must match their exact expected modes (typos or deleting `if:` fail closed).
    const typoGatewayMode = workflow.replace(
      "        if: ${{ !cancelled() && steps.up.outcome == 'success' && matrix.mode == 'cp-dp' }}\n",
      "        if: ${{ !cancelled() && steps.up.outcome == 'success' && matrix.mode == 'cp-dpp' }}\n",
    );
    assert.notEqual(typoGatewayMode, workflow);
    assert.throws(
      () => assertCiQualificationGates(typoGatewayMode),
      /undeclared matrix mode: cp-dpp|must match its expected Gateway Modes/,
    );

    const missingGatewayModeIf = workflow.replace(
      "        if: ${{ !cancelled() && steps.up.outcome == 'success' && matrix.mode == 'cp-dp' }}\n",
      "",
    );
    assert.notEqual(missingGatewayModeIf, workflow);
    assert.throws(
      () => assertCiQualificationGates(missingGatewayModeIf),
      /must keep its !cancelled\(\) && steps\.up\.outcome == 'success' condition/,
    );

    const missingPageReadsIf = workflow.replace(
      "      - name: Verify every page read through the BFF\n        if: ${{ !cancelled() && steps.up.outcome == 'success' }}\n",
      "      - name: Verify every page read through the BFF\n",
    );
    assert.notEqual(missingPageReadsIf, workflow);
    assert.throws(
      () => assertCiQualificationGates(missingPageReadsIf),
      /must keep its !cancelled\(\) && steps\.up\.outcome == 'success' condition/,
    );

    // Making a verification step branch-only, failure-only, continue-on-error, explicit-key,
    // escaped-key, or masking a step condition with nested `env.if` must fail closed.
    const verifyStep = "      - name: Log in, and check the forwarded headers nginx sends oauth2-proxy\n";
    for (const [mutation, pattern] of [
      [`${verifyStep}        if: github.ref == 'refs/heads/main'\n`, /disallowed step condition/],
      [`${verifyStep}        if: failure()\n`, /disallowed step condition/],
      [`${verifyStep}        if: false\n        env:\n          if: always()\n`, /disallowed step condition/],
      [`${verifyStep}        ? "if"\n        : false\n`, /explicit YAML keys/],
      [`${verifyStep}        continue-on-error: true\n`, /must not use continue-on-error/],
      [`${verifyStep}        "\\x69f": github.ref == 'refs/heads/main'\n`, /quoted YAML keys/],
      [`${verifyStep}        "\\u0063ontinue-on-error": true\n`, /quoted YAML keys/],
    ]) {
      const mutated = workflow.replace(verifyStep, mutation);
      assert.notEqual(mutated, workflow);
      assert.throws(() => assertCiQualificationGates(mutated), pattern);
    }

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
      /must be a static block mapping|must only define browser|flow-style YAML mappings|must not exclude matrix legs|is not a job/,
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

  it("publishes a main image only after every other ci.yml job", () => {
    const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
    const jobs = splitWorkflowJobs(workflow);
    const publishing = ["docker", "docker-manifest"];
    const gates = new Set();
    const queue = ["docker"];
    while (queue.length > 0) {
      for (const dep of parseJobNeeds(jobs.get(queue.shift()))) {
        if (gates.has(dep)) continue;
        gates.add(dep);
        queue.push(dep);
      }
    }
    assert.deepEqual(
      [...gates].sort(),
      [...jobs.keys()].filter((id) => !publishing.includes(id)).sort(),
    );
    assert.deepEqual(parseJobNeeds(jobs.get("docker-manifest")), ["docker"]);
    // A condition with a status function would run the job after a failed gate.
    const condition = "github.event_name == 'push' && github.ref == 'refs/heads/main'";
    for (const id of publishing) {
      assert.equal(getJobSingleLineProperty(jobs.get(id), "if"), condition);
      const continued = jobs.get(id).replace(`if: ${condition}\n`, `if: ${condition}\n      || always()\n`);
      assert.notEqual(continued, jobs.get(id));
      assert.throws(() => getJobSingleLineProperty(continued, "if"), /if continues on another line/);
    }
  });

  describe("the publishing environments and their Docker Hub secrets", () => {
    // An environment's deployment policy and secrets apply only to the jobs
    // that name it.
    const environments = {
      "ci.yml docker": "main-images",
      "ci.yml docker-manifest": "main-images",
      "release.yml docker": "release",
      "release.yml docker-manifest": "release",
      "release.yml create-release": "release",
    };
    const reserved = new Set(Object.values(environments));
    const directory = new URL("../.github/workflows/", import.meta.url);
    const workflows = readdirSync(directory)
      .map((file) => [file, readFileSync(new URL(file, directory), "utf8")]);

    const unescapeYaml = (text) =>
      text.replace(YAML_ESCAPE_PATTERN, (_escape, x, u, U, lineBreak) => {
        const code = x ?? u ?? U;
        if (code) return String.fromCodePoint(Math.min(Number.parseInt(code, 16), 0x10ffff));
        return lineBreak === undefined ? " " : "";
      });

    /**
     * Whether `text` may read a Docker Hub secret. Where an expression or a
     * comment ends depends on the YAML around it, so this looks for neither:
     * the word `secrets` may only be part of another secret's name. Only some
     * scalars have escapes, so the text counts as written and unescaped.
     */
    function mayReadDockerHub(text) {
      return [text, unescapeYaml(text)].some((reading) =>
        SECRETS_WORD_PATTERN.test(reading.replace(OTHER_SECRET_PATTERN, "")));
    }

    /** Whether `rest` has an alias for an anchor in `block`. Any `&name` and `*name` count. */
    function sharesAnchor(block, rest) {
      const aliases = new Set([...rest.matchAll(YAML_ALIAS_PATTERN)].map(([, name]) => name));
      return [...block.matchAll(YAML_ANCHOR_PATTERN)].some(([, name]) => aliases.has(name));
    }

    function misuses(files) {
      const found = [];
      const missing = new Set(Object.keys(environments));
      for (const [file, workflow] of files) {
        let outside = workflow;
        for (const [name, block] of splitWorkflowJobs(workflow)) {
          const id = `${file} ${name}`;
          const environment = jobEnvironment(id, block);
          outside = outside.replace(block, "");
          if (missing.delete(id)) {
            if (environment !== environments[id]) found.push(`${id} does not run in ${environments[id]}`);
            if (sharesAnchor(block, workflow.replace(block, ""))) {
              found.push(`${id} has a YAML anchor that is used outside it`);
            }
            continue;
          }
          if (reserved.has(environment)) found.push(`${id} runs in ${environment}`);
          if (mayReadDockerHub(block)) found.push(`${id} can read a Docker Hub secret`);
        }
        if (mayReadDockerHub(outside)) found.push(`${file} can read a Docker Hub secret outside its jobs`);
      }
      return [...found, ...[...missing].map((id) => `${id} is missing`)];
    }

    /** `misuses` of the real workflows and one more, made of `lines`. */
    const misusesWith = (lines) =>
      misuses([...workflows, ["other.yml", ["name: Other", "on: push", ...lines, ""].join("\n")]]);

    it("are used by the publishing jobs only, each in its environment", () => {
      assert.deepEqual(misuses(workflows), []);
    });

    it("reports a publishing job that is missing or in another environment", () => {
      const changed = workflows.map(([file, workflow]) => [
        file,
        file === "ci.yml" ? workflow.replace("    environment: main-images\n", "    environment: release\n") : workflow,
      ]);
      assert.deepEqual(misuses(changed), ["ci.yml docker does not run in main-images"]);
      assert.deepEqual(
        misuses(workflows.filter(([file]) => file !== "ci.yml")),
        ["ci.yml docker is missing", "ci.yml docker-manifest is missing"],
      );
    });

    for (const [form, lines, expected] of [
      ["a plain name", ["jobs:", "  other:", "    environment: main-images"], ["other.yml other runs in main-images"]],
      [
        "a quoted name in another case",
        ["jobs:", "  other:", '    "environment": "Release" # the environment'],
        ["other.yml other runs in release"],
      ],
      [
        "a mapping",
        ["jobs:", "  other:", "    environment:", "      # where it runs", "      url: https://example.com", "      name: release"],
        ["other.yml other runs in release"],
      ],
      [
        "a comment on the job's key",
        ["jobs:", "  # first", "  other: # publishes nothing", "    environment: release", "    env:", "      TOKEN: ${{ secrets.dockerhub_token }}"],
        ["other.yml other runs in release", "other.yml other can read a Docker Hub secret"],
      ],
      [
        "secrets given to a called workflow",
        ["jobs:", "  other:", "    uses: ./.github/workflows/ci.yml", "    secrets: inherit"],
        ["other.yml other can read a Docker Hub secret"],
      ],
      [
        "a variable that only looks like a secret",
        ["jobs:", "  other:", "    runs-on: ubuntu-26.04", "    env:", "      DOCKERHUB_REPOSITORY: example/image"],
        [],
      ],
      [
        "other indentation",
        ["jobs:", "    other:", "          runs-on: ubuntu-26.04", "          environment:", "           name: main-images", "    last:", "      environment: release"],
        ["other.yml other runs in main-images", "other.yml last runs in release"],
      ],
      [
        "a secret after the jobs",
        ["jobs:", "  other:", "    runs-on: ubuntu-26.04", "env:", "  TOKEN: ${{ secrets.DOCKERHUB_TOKEN }}"],
        ["other.yml can read a Docker Hub secret outside its jobs"],
      ],
      [
        "a secret after an unfinished expression",
        ["jobs:", "  other:", "    # ${{ '", "    env:", `      TOKEN: "\${{ format('}}{0}', secrets.DOCKERHUB_TOKEN) }}"`],
        ["other.yml other can read a Docker Hub secret"],
      ],
      [
        "a secret's name in a comment",
        ["jobs:", "  other:", "    # not secrets.DOCKERHUB_TOKEN", "    runs-on: ubuntu-26.04"],
        ["other.yml other can read a Docker Hub secret"],
      ],
      [
        "an expression that goes on after a `#` in a block scalar",
        ["jobs:", "  other:", "    env:", "      TOKEN: >-", "        ${{ format('", "        # {0}', secrets.DOCKERHUB_TOKEN) }}"],
        ["other.yml other can read a Docker Hub secret"],
      ],
      [
        "secrets given to a called workflow after a backslash",
        ["jobs:", "  other:", "    name: other\\", "    secrets: inherit", "    uses: ./.github/workflows/ci.yml"],
        ["other.yml other can read a Docker Hub secret"],
      ],
      ["another environment", ["jobs:", "  other:", "    environment: branch-pruning", "    env:", "      NAME: release"], []],
    ]) {
      it(`reads ${form}`, () => assert.deepEqual(misusesWith(lines), expected));
    }

    const jobWithToken = (value) =>
      ["jobs:", "  other:", "    runs-on: ubuntu-26.04", "    env:", `      TOKEN: ${value}`];

    for (const value of [
      "${{ secrets['DOCKERHUB_TOKEN'] }}",
      "'${{ secrets[''DOCKERHUB_TOKEN''] }}'",
      "${{ secrets[matrix.secret] }}",
      "${{ secrets[format('DOCKERHUB_{0}', 'TOKEN')] }}",
      "${{ toJSON(secrets) }}",
      "${{ join(secrets.*, ' ') }}",
      "${{ format('}}{0}', secrets.DOCKERHUB_TOKEN) }}",
      "${{ secrets.GITHUB_TOKEN || secrets.DOCKERHUB_TOKEN }}",
      '"${{ s\\x65crets.DOCKERHUB_TOKEN }}"',
      '"\\u0024{{ secrets.DOCKERHUB_TOKEN }}"',
      "'${{ format(''}}{0}'', secrets.DOCKERHUB_TOKEN) }}'",
      '"${{ github.ref &&\\tsecrets.DOCKERHUB_TOKEN }}"',
    ]) {
      it(`finds the read in ${value}`, () =>
        assert.deepEqual(misusesWith(jobWithToken(value)), ["other.yml other can read a Docker Hub secret"]));
    }

    // These read nothing. Telling them apart would take a YAML parser.
    for (const value of ["the secrets are elsewhere", "${{ github.ref_name == 'secrets' }}"]) {
      it(`refuses the word in ${value}`, () =>
        assert.deepEqual(misusesWith(jobWithToken(value)), ["other.yml other can read a Docker Hub secret"]));
    }

    for (const value of ["${{ secrets.GITHUB_TOKEN }}", "${{ github.token }}"]) {
      it(`accepts ${value}`, () => assert.deepEqual(misusesWith(jobWithToken(value)), []));
    }

    describe("an `&` in a publishing job", () => {
      const environment = "    environment: main-images\n";
      const command = "          mkdir -p /tmp/digests\n";
      /** `misuses` after `from` in the `docker` job of ci.yml became `to` and `end` was added to the file. */
      const misusesAfter = (from, to, end = "") =>
        misuses(workflows.map(([file, workflow]) => {
          if (file !== "ci.yml") return [file, workflow];
          assert.ok(splitWorkflowJobs(workflow).get("docker").includes(from));
          return [file, workflow.replace(from, to) + end];
        }));

      for (const property of ["env: &login", '"env":&login']) {
        it(`is reported if another job has the alias of ${property}`, () =>
          assert.deepEqual(
            misusesAfter(
              environment,
              `${environment}    ${property}\n      A: b\n`,
              "  other:\n    runs-on: ubuntu-26.04\n    env: *login\n",
            ),
            ["ci.yml docker has a YAML anchor that is used outside it"],
          ));
      }

      it("is accepted without an alias", () => {
        assert.deepEqual(misusesAfter(environment, `${environment}    env: &login\n      A: b\n`), []);
        assert.deepEqual(misusesAfter(command, command.replace("\n", " &>/dev/null\n")), []);
      });
    });

    for (const [form, lines, message] of [
      ["an expression", ["jobs:", "  other:", "    environment: ${{ inputs.target }}"], /cannot read the environment/],
      ["an alias", ["jobs:", "  other:", "    environment: *target"], /cannot read the environment/],
      ["a flow mapping", ["jobs:", "  other:", "    environment: { name: release }"], /cannot read the environment/],
      ["an escaped name", ["jobs:", "  other:", '    environment: "rel\\x65ase"'], /cannot read the environment/],
      ["a name on two lines", ["jobs:", "  other:", "    environment: main-images", "      staging"], /environment continues on another line/],
      [
        "a mapped name on two lines",
        ["jobs:", "  other:", "    environment:", "      name: main-images", "        staging"],
        /name continues on another line/,
      ],
      ["a mapping without a name", ["jobs:", "  other:", "    environment:", "      url: https://example.com"], /cannot read the environment/],
      ["an escaped key", ["jobs:", "  other:", '    "environm\\x65nt": release'], /unrecognized job property/],
      ["a merge key", ["jobs:", "  other:", "    <<: *publish"], /unrecognized job property/],
      ["a job given as an alias", ["jobs:", "  other: *publish"], /inline job mapping/],
      ["a job given as a flow mapping", ["jobs:", "  other: { environment: release }"], /inline job mapping/],
      ["jobs given as a flow mapping", ["jobs: { other: { environment: release } }"], /must have a jobs: section/],
    ]) {
      it(`fails on ${form}`, () => assert.throws(() => misusesWith(lines), message));
    }
  });

  it("gates release builds on Pre-publication Gates running ci.yml on the tagged commit", () => {
    const releaseWorkflow = readFileSync(
      new URL("../.github/workflows/release.yml", import.meta.url),
      "utf8",
    );
    assertReleaseWorkflowGates(releaseWorkflow);

    // Adding unquoted, quoted, or explicit `if` / `continue-on-error` to docker would bypass failed gates.
    for (const bypassLine of [
      "    if: ${{ always() }}\n",
      '    "if": ${{ always() }}\n',
      "    'if': ${{ always() }}\n",
      '    "continue-on-error": true\n',
      '    "\\x69f": ${{ always() }}\n',
      '    ? "if"\n    : ${{ always() }}\n',
    ]) {
      const mutated = releaseWorkflow.replace(
        "    needs: [verify-qualification-gates, release-metadata]\n",
        `    needs: [verify-qualification-gates, release-metadata]\n${bypassLine}`,
      );
      assert.notEqual(mutated, releaseWorkflow);
      assert.throws(
        () => assertReleaseWorkflowGates(mutated),
        /must not override gate failures|quoted YAML keys|explicit YAML keys/,
      );
    }

    // Swallowing failures in verify-qualification-gates must fail closed.
    const swallowedGateVerify = releaseWorkflow.replace(
      "        run: node scripts/hosted-qualification.mjs verify-current-run\n",
      "        run: node scripts/hosted-qualification.mjs verify-current-run || true\n",
    );
    assert.notEqual(swallowedGateVerify, releaseWorkflow);
    assert.throws(
      () => assertReleaseWorkflowGates(swallowedGateVerify),
      /verify-qualification-gates must invoke standalone hosted-qualification\.mjs verify-current-run/,
    );

    // Making `Wait for earlier release runs` conditional or continue-on-error would let a tag
    // publish without waiting for older release runs.
    const orderStepHeader = "      - name: Wait for earlier release runs\n";
    for (const [mutation, pattern] of [
      [
        `${orderStepHeader}        if: github.ref == 'refs/heads/main'\n`,
        /Wait for earlier release runs must run unconditionally/,
      ],
      [
        `${orderStepHeader}        continue-on-error: true\n`,
        /must not use continue-on-error/,
      ],
      [
        `${orderStepHeader}        ? "if"\n        : false\n`,
        /explicit YAML keys/,
      ],
    ]) {
      const mutated = releaseWorkflow.replace(orderStepHeader, mutation);
      assert.notEqual(mutated, releaseWorkflow);
      assert.throws(() => assertReleaseWorkflowGates(mutated), pattern);
    }

    // Commenting out or swallowing failures in the ordering or pairing-readiness command must fail closed.
    const foldedOrderCommand = releaseWorkflow.replace(
      "        run: node scripts/release-run-order.mjs wait\n",
      "        run: >-\n          # wait for older runs\n            \n          node scripts/release-run-order.mjs wait\n",
    );
    assert.notEqual(foldedOrderCommand, releaseWorkflow);
    assert.doesNotThrow(() => assertReleaseWorkflowGates(foldedOrderCommand));

    for (const defaultsKey of ["defaults", "'defaults'", '"defaults"']) {
      const workflowDefaultsShell = releaseWorkflow.replace(
        "\njobs:\n",
        `\n${defaultsKey}:\n  run:\n    shell: 'bash {0}'\n\njobs:\n`,
      );
      assert.notEqual(workflowDefaultsShell, releaseWorkflow);
      assert.throws(
        () => assertReleaseWorkflowGates(workflowDefaultsShell),
        /must not override default fail-fast shell with workflow defaults|quoted YAML keys/,
      );
    }

    const jobDefaultsShell = releaseWorkflow.replace(
      "  docker-manifest:\n",
      "  docker-manifest:\n    defaults:\n      run:\n        shell: 'bash {0}'\n",
    );
    assert.notEqual(jobDefaultsShell, releaseWorkflow);
    assert.throws(
      () => assertReleaseWorkflowGates(jobDefaultsShell),
      /must not override default fail-fast shell with job defaults/,
    );

    for (const [replacement, pattern] of [
      [
        "        # node scripts/release-run-order.mjs wait\n        run: echo ok\n",
        /Wait for earlier release runs must invoke standalone release-run-order\.mjs wait/,
      ],
      [
        "        run: node scripts/release-run-order.mjs wait\n          || true\n",
        /Wait for earlier release runs must invoke standalone release-run-order\.mjs wait/,
      ],
      [
        "        run: node scripts/release-run-order.mjs wait || true\n",
        /Wait for earlier release runs must invoke standalone release-run-order\.mjs wait/,
      ],
    ]) {
      const mutated = releaseWorkflow.replace(
        "        run: node scripts/release-run-order.mjs wait\n",
        replacement,
      );
      assert.notEqual(mutated, releaseWorkflow);
      assert.throws(() => assertReleaseWorkflowGates(mutated), pattern);
    }

    for (const [replacement, pattern] of [
      [
        "          # node scripts/supported-pairing.mjs release-ready\n          echo ok\n",
        /release-metadata pairing step must run standalone supported-pairing\.mjs release-ready/,
      ],
      [
        "          node scripts/supported-pairing.mjs release-ready || true\n",
        /release-metadata pairing step must run standalone supported-pairing\.mjs release-ready/,
      ],
      [
        "          set +e\n          node scripts/supported-pairing.mjs release-ready\n",
        /release-metadata pairing step must run standalone supported-pairing\.mjs release-ready/,
      ],
      [
        "          if\n            node scripts/supported-pairing.mjs release-ready\n          then\n            true\n          fi\n",
        /release-metadata pairing step must run standalone supported-pairing\.mjs release-ready/,
      ],
    ]) {
      const mutated = releaseWorkflow.replace(
        "          node scripts/supported-pairing.mjs release-ready\n",
        replacement,
      );
      assert.notEqual(mutated, releaseWorkflow);
      assert.throws(() => assertReleaseWorkflowGates(mutated), pattern);
    }
  });
});

describe("runtime release-gate job verification", () => {
  const sha = "a".repeat(40);
  const refName = "v1.0.1";
  const runId = 47458265401;
  const runAttempt = 2;

  function buildPassingJobsPayload() {
    const required = requiredReleaseGateJobNames(sha, refName);
    const jobs = required.map((name, index) => ({
      id: 1000 + index,
      name,
      run_id: runId,
      run_attempt: runAttempt,
      head_sha: sha,
      status: "completed",
      conclusion: "success",
    }));
    // Include realistic non-qualification jobs from the same release run (skipped main-only
    // Docker jobs in ci.yml and the currently-running verifier job itself).
    jobs.push(
      {
        id: 2001,
        name: `${QUALIFICATION_CALLER_JOB} / Docker (\${{ matrix.platform }})`,
        run_id: runId,
        run_attempt: runAttempt,
        head_sha: sha,
        status: "completed",
        conclusion: "skipped",
      },
      {
        id: 2002,
        name: `${QUALIFICATION_CALLER_JOB} / Docker Manifest`,
        run_id: runId,
        run_attempt: runAttempt,
        head_sha: sha,
        status: "completed",
        conclusion: "skipped",
      },
      {
        id: 2003,
        name: "Verify Pre-publication Gates",
        run_id: runId,
        run_attempt: runAttempt,
        head_sha: sha,
        status: "in_progress",
        conclusion: null,
      },
    );
    return { total_count: jobs.length, jobs };
  }

  it("verifies all 17 required jobs succeeded in the current release run attempt", () => {
    const payload = buildPassingJobsPayload();
    const result = verifyReleaseGateJobs(payload, { runId, runAttempt, sha, refName });
    assert.deepEqual(result, {
      verified: true,
      runId,
      runAttempt,
      sha,
      refName,
      jobCount: QUALIFICATION_JOBS.length + 1,
    });
  });

  it("refuses any skipped, failed, missing, duplicated, or identity-mismatched qualification job", () => {
    for (const [label, mutate, pattern] of [
      [
        "skipped Quality Gate (Node 22)",
        (payload) => {
          const target = payload.jobs.find((job) => job.name.endsWith("Quality Gate (Node 22)"));
          target.conclusion = "skipped";
        },
        /required qualification job did not succeed.*Quality Gate \(Node 22\).*conclusion=skipped/,
      ],
      [
        "failed Starter Production Profile",
        (payload) => {
          const target = payload.jobs.find((job) => job.name.endsWith("Starter Production Profile"));
          target.conclusion = "failure";
        },
        /required qualification job did not succeed.*Starter Production Profile.*conclusion=failure/,
      ],
      [
        "missing Qualification Source",
        (payload) => {
          payload.jobs = payload.jobs.filter((job) => !job.name.includes("Qualification Source"));
          payload.total_count = payload.jobs.length;
        },
        /missing required qualification job.*Qualification Source/,
      ],
      [
        "duplicate Quality Gate (Node 24)",
        (payload) => {
          const target = payload.jobs.find((job) => job.name.endsWith("Quality Gate (Node 24)"));
          payload.jobs.push({ ...target, id: 9999 });
          payload.total_count = payload.jobs.length;
        },
        /duplicate required qualification job.*Quality Gate \(Node 24\)/,
      ],
      [
        "mismatched head_sha",
        (payload) => {
          payload.jobs[0].head_sha = "b".repeat(40);
        },
        /qualification job identity mismatch/,
      ],
      [
        "mismatched run_attempt",
        (payload) => {
          payload.jobs[0].run_attempt = 1;
        },
        /qualification job identity mismatch/,
      ],
    ]) {
      const payload = buildPassingJobsPayload();
      mutate(payload);
      assert.throws(
        () => verifyReleaseGateJobs(payload, { runId, runAttempt, sha, refName }),
        pattern,
        `expected failure for ${label}`,
      );
    }
  });

  it("retries transient API errors and settling jobs without retrying skipped gates", async () => {
    const sleeps = [];
    let calls = 0;

    const result = await verifyCurrentRunGates({
      runId,
      runAttempt,
      sha,
      refName,
      readJobs: () => fetchCurrentRunJobs({
        repository: "ferrum-edge/ferrum-foundry",
        runId,
        runAttempt,
        token: "secret-token",
        fetchImpl: async () => {
          calls += 1;
          if (calls === 1) {
            return { ok: false, status: 503, headers: new Headers(), text: async () => "" };
          }
          const payload = buildPassingJobsPayload();
          if (calls === 2) {
            // Simulate brief GitHub API lag where a job is still settling as in_progress.
            payload.jobs[1].status = "in_progress";
            payload.jobs[1].conclusion = null;
          }
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify(payload),
          };
        },
      }),
      retryBaseDelayMs: 500,
      sleep: async (ms) => { sleeps.push(ms); },
      log: () => {},
    });

    assert.equal(calls, 3);
    assert.equal(result.verified, true);
    assert.deepEqual(sleeps, [500, 1000]);

    // A skipped required gate must fail immediately without retrying.
    let skippedCalls = 0;
    const skippedSleeps = [];
    await assert.rejects(
      verifyCurrentRunGates({
        runId,
        runAttempt,
        sha,
        refName,
        readJobs: async () => {
          skippedCalls += 1;
          const payload = buildPassingJobsPayload();
          payload.jobs[1].conclusion = "skipped";
          return payload;
        },
        sleep: async (ms) => { skippedSleeps.push(ms); },
        log: () => {},
      }),
      /conclusion=skipped/,
    );
    assert.equal(skippedCalls, 1);
    assert.deepEqual(skippedSleeps, []);
  });

  it("paginates run jobs across pages and rejects incomplete or drifted job pages as transient", async () => {
    const page1Jobs = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, name: `Job ${i + 1}` }));
    const page2Jobs = [{ id: 101, name: "Job 101" }];
    const urls = [];

    const combined = await fetchCurrentRunJobs({
      repository: "ferrum-edge/ferrum-foundry",
      runId,
      runAttempt,
      token: "secret-token",
      fetchImpl: async (url) => {
        urls.push(url);
        const page = Number(new URL(url).searchParams.get("page"));
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            total_count: 101,
            jobs: page === 1 ? page1Jobs : page2Jobs,
          }),
        };
      },
    });
    assert.equal(combined.total_count, 101);
    assert.equal(combined.jobs.length, 101);
    assert.equal(urls.length, 2);

    await assert.rejects(
      fetchCurrentRunJobs({
        repository: "ferrum-edge/ferrum-foundry",
        runId,
        runAttempt,
        token: "secret-token",
        fetchImpl: async (url) => {
          const page = Number(new URL(url).searchParams.get("page"));
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              total_count: page === 1 ? 101 : 102,
              jobs: page === 1 ? page1Jobs : page2Jobs,
            }),
          };
        },
      }),
      /incomplete/,
    );
  });
});
