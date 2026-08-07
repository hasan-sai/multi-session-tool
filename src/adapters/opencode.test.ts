import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePartData, isApprovalWait, blockedTool, pendingQuestion } from "./opencode.js";

const toolPart = (status: string, output: string | undefined, time: number) =>
  parsePartData(
    JSON.stringify({
      type: "tool",
      tool: "read",
      state: {
        status,
        ...(output !== undefined ? { metadata: { output } } : {}),
      },
    }),
    time
  );

const stepFinish = (time: number) =>
  parsePartData(JSON.stringify({ type: "step-finish" }), time);

test("opencode: running tool with empty metadata.output is NOT streaming", () => {
  const part = toolPart("running", "", 1000);
  assert.equal(part?.type, "tool");
  assert.equal(part?.status, "running");
  assert.equal(part?.streaming, false);
  assert.equal(part?.hasMeta, true);
});

test("opencode: running tool with real output IS streaming", () => {
  const part = toolPart("running", "build ok\n", 1000);
  assert.equal(part?.streaming, true);
});

test("opencode: tool with no metadata at all is NOT streaming", () => {
  const part = toolPart("running", undefined, 1000);
  assert.equal(part?.streaming, false);
  assert.equal(part?.hasMeta, false);
});

test("opencode: malformed part data is skipped", () => {
  assert.equal(parsePartData("not json", 1), undefined);
});

test("opencode: parses question-tool parts with their questions", () => {
  const part = parsePartData(
    JSON.stringify({
      type: "tool",
      tool: "question",
      state: {
        status: "running",
        input: {
          questions: [
            { question: "Do it?", options: [{ label: "yes" }] },
            { question: "How?" },
          ],
        },
      },
    }),
    1000
  );
  assert.ok(part);
  assert.equal(part.tool, "question");
  assert.equal(part.questionText, "Do it? | How?");
});

test("opencode: frozen bare tool part after approvalMs is an approval wait", () => {
  const frozen = toolPart("running", undefined, 0);
  assert.ok(frozen);
  assert.equal(isApprovalWait([frozen], 100_000), true);
});

test("opencode: frozen bare tool part younger than approvalMs is not yet flagged", () => {
  const fresh = toolPart("running", undefined, 100_000);
  assert.ok(fresh);
  assert.equal(isApprovalWait([fresh], 100_000), false);
});

test("opencode: bare tool part with empty-output metadata is still an approval wait", () => {
  const withMeta = toolPart("running", "", 0);
  assert.ok(withMeta);
  assert.equal(withMeta.hasMeta, true);
  assert.equal(isApprovalWait([withMeta], 100_000), true);
});

test("opencode: streaming tool part is never an approval wait", () => {
  const streaming = toolPart("running", "…", 0);
  assert.ok(streaming);
  assert.equal(isApprovalWait([streaming], 100_000), false);
});

test("opencode: text parts streamed after the tool do not hide the blocked tool", () => {
  const text = parsePartData(JSON.stringify({ type: "text", text: "writing…" }), 5);
  const tool = toolPart("running", undefined, 0);
  assert.ok(text);
  assert.ok(tool);
  assert.equal(blockedTool([text, tool])?.time, 0);
  assert.equal(isApprovalWait([text, tool], 100_000), true);
});

test("opencode: step-finish closes the turn and unblocks a stale tool part", () => {
  const finish = stepFinish(10);
  const staleTool = toolPart("running", undefined, -100_000);
  assert.ok(finish);
  assert.ok(staleTool);
  assert.equal(blockedTool([finish, staleTool]), undefined);
  assert.equal(isApprovalWait([finish, staleTool], 100_000), false);
});

test("opencode: empty parts are never an approval wait", () => {
  assert.equal(isApprovalWait([], 100_000), false);
});

test("opencode: unanswered question tool is a pending question", () => {
  const q = parsePartData(
    JSON.stringify({
      type: "tool",
      tool: "question",
      state: { status: "running", input: { questions: [{ question: "Proceed?" }] } },
    }),
    0
  );
  assert.ok(q);
  assert.equal(pendingQuestion([q])?.questionText, "Proceed?");
});

test("opencode: answered question tool is not a pending question", () => {
  const q = parsePartData(
    JSON.stringify({
      type: "tool",
      tool: "question",
      state: {
        status: "completed",
        input: { questions: [{ question: "Proceed?" }] },
        metadata: { answers: [["yes"]] },
      },
    }),
    0
  );
  assert.ok(q);
  assert.equal(pendingQuestion([q]), undefined);
});

test("opencode: step-finish clears a pending question", () => {
  const q = parsePartData(
    JSON.stringify({
      type: "tool",
      tool: "question",
      state: { status: "running", input: { questions: [{ question: "Proceed?" }] } },
    }),
    0
  );
  const finish = stepFinish(5);
  assert.ok(q);
  assert.ok(finish);
  assert.ok(!pendingQuestion([finish, q]));
});
