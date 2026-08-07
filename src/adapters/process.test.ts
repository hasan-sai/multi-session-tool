import { test } from "node:test";
import assert from "node:assert/strict";
import { isBackgroundServerCmdline } from "./process";
import { sessionIdFromCmdline } from "./base";

test("process: background server cmdlines are excluded", () => {
  assert.equal(
    isBackgroundServerCmdline(
      "/home/skylab/.vscode/extensions/openai.chatgpt-26.715.61943-linux-x64/bin/linux-x86_64/codex -c features.code_mode_host=true app-server --analytics-default-enabled"
    ),
    true
  );
  assert.equal(
    isBackgroundServerCmdline("/usr/bin/codex mcp serve"),
    true
  );
  assert.equal(
    isBackgroundServerCmdline("/usr/bin/claude mcp serve"),
    true
  );
  assert.equal(isBackgroundServerCmdline("opencode serve"), true);
});

test("process: interactive agent cmdlines are kept", () => {
  assert.equal(isBackgroundServerCmdline("codex"), false);
  assert.equal(
    isBackgroundServerCmdline("node /home/skylab/.nvm/versions/node/v26.5.0/bin/codex resume 019fd0e3-ae23-70a2-a1d0-22f2b7313190"),
    false
  );
  assert.equal(isBackgroundServerCmdline("opencode -s ses_02f5a2ff0ffeA7l7tIOobssEyf"), false);
  assert.equal(isBackgroundServerCmdline("/usr/bin/claude"), false);
});

test("base: transcript session id is extracted from harness cmdline", () => {
  assert.equal(
    sessionIdFromCmdline(
      "codex",
      "node /home/skylab/.nvm/versions/node/v26.5.0/bin/codex resume 019fd0e3-ae23-70a2-a1d0-22f2b7313190"
    ),
    "019fd0e3-ae23-70a2-a1d0-22f2b7313190"
  );
  assert.equal(
    sessionIdFromCmdline("opencode", "opencode -s ses_02f5a2ff0ffeA7l7tIOobssEyf"),
    "ses_02f5a2ff0ffeA7l7tIOobssEyf"
  );
  assert.equal(sessionIdFromCmdline("claude", "claude --resume abc123def456"), "abc123def456");
  assert.equal(sessionIdFromCmdline("codex", "/usr/bin/codex"), undefined);
  assert.equal(sessionIdFromCmdline("opencode", "opencode"), undefined);
});
