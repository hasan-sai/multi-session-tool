import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { homedir } from "node:os";
import { isExcludedCwd } from "./config.js";

const noMistakes = join(homedir(), ".no-mistakes");

test("config: excludes paths under the no-mistakes root", () => {
  assert.equal(
    isExcludedCwd(join(noMistakes, "worktrees", "abc123", "SES1")),
    true
  );
  assert.equal(isExcludedCwd(noMistakes), true);
});

test("config: does not exclude normal project dirs", () => {
  assert.equal(isExcludedCwd(join(homedir(), "Documents", "aim-project")), false);
  assert.equal(isExcludedCwd(undefined), false);
  assert.equal(isExcludedCwd(""), false);
});

test("config: prefix match is not substring-blind", () => {
  assert.equal(isExcludedCwd(`${noMistakes}ish/project`), false);
});
