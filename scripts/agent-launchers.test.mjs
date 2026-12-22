import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// The launcher tests under .agents/skills are Python and use stub executables
// only: no agent CLI is started and no model request is made.
const SKILLS = fileURLToPath(new URL("../.agents/skills", import.meta.url));

const suites = readdirSync(SKILLS)
  .flatMap((skill) => [skill, join(skill, "scripts")])
  .filter((directory) => existsSync(join(SKILLS, directory)))
  .flatMap((directory) =>
    readdirSync(join(SKILLS, directory))
      .filter((name) => /^test_.*\.py$/.test(name))
      .map((name) => join(directory, name)),
  );

describe("agent launchers", () => {
  it("finds the worktree isolation tests", () => {
    assert.ok(suites.includes(join("_lib", "test_worktree_isolation.py")));
  });

  for (const suite of suites) {
    it(`passes ${suite}`, () => {
      const result = spawnSync("python3", ["-I", join(SKILLS, suite)], { encoding: "utf8" });
      assert.equal(result.status, 0, `${result.error ?? ""}${result.stdout}${result.stderr}`);
    });
  }
});
