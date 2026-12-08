import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { EditingSession } from "../editor/session.js";
import { analyseCapture } from "../attribution/report.js";
import { queueSpan } from "../attribution/events.js";
import { presetPolicy, readPolicy } from "../release/policy.js";
import { evaluateBudget, explainReason, evaluateQueueBudget } from "../release/gate.js";
import { assessQueueBudget } from "../release/queue.js";
import { issueEdition } from "../release/edition.js";

const sample = JSON.parse(await readFile(new URL("../samples/field-notes.json", import.meta.url), "utf8"));
const draft = new EditingSession(sample).dispatch({ kind: "replace", text: "Queue proof" }).document;

// Build a sealed one-edit run on the shared origin-relative clock. The timeline
// is fully controlled so the queue window and the post-processor waits can be
// separated.
function makeRun(options = {}) {
  const {
    queue = 80,
    handler = 6,
    postWait = 120,
    native = undefined,
    trusted = true,
    clock = "dom",
    inputTime = 100
  } = options;
  const processingStart = inputTime + queue;
  const processingEnd = processingStart + handler;
  const committed = processingEnd;
  const dispatch = processingStart;
  const firstFrame = committed + 10;
  const renderStart = firstFrame + 2;
  const applied = renderStart + 8;
  const nextFrame = firstFrame + 120;
  const observed = applied + postWait;
  const event = native === undefined
    ? {
      type: "event", name: "keydown", start: inputTime,
      duration: observed - inputTime + 40,
      processingStart, processingEnd, interactionId: 9001, control: null
    }
    : native;
  return {
    version: 1,
    id: "queue-run-" + queue + "-" + trusted,
    label: "Queue proof",
    state: "sealed",
    documentId: "field-notes",
    firstRevision: 0,
    lastRevision: 1,
    origin: 1000,
    start: 0,
    end: observed + 50,
    capabilities: { event: true, longtask: true },
    omittedNative: 0,
    omittedEdits: 0,
    dropped: {},
    native: event ? [event] : [],
    operations: [{
      id: 1,
      run: "queue-run-" + queue + "-" + trusted,
      kind: "replace",
      owner: "writing",
      target: "arrival",
      touched: ["arrival"],
      before: 0,
      after: 1,
      dispatch,
      committed,
      input: { name: "keydown", trusted, time: inputTime, clock },
      receipt: {
        status: "frame", revision: 1, queued: committed,
        firstFrame, renderStart, applied, nextFrame, observed
      }
    }]
  };
}

function queuePolicy(writingQueue, extra = {}) {
  const policy = presetPolicy("editorial");
  policy.owners.writing.queue = writingQueue;
  Object.assign(policy.owners.writing, extra);
  return policy;
}

test("queue span is trusted-input to processing-start and excludes handler and later waits", () => {
  const run = makeRun({ queue: 80, handler: 6, postWait: 500 });
  const row = analyseCapture(run).rows[0];
  assert.equal(row.queue, 80);
  assert.deepEqual(row.queueSpan, { start: 100, end: 180, queue: 80, nativeDelay: 80 });
  assert.equal(row.native.inputDelay, 80);
  // The processor itself was fast and the preview/frame waits were huge.
  assert.equal(row.handler, 6);
  assert.ok(row.phases.waiting > 0);
  assert.ok(row.phases.frameGap > 0);
  assert.equal(queueSpan(run.operations[0], null), null);
});

test("a fast processor with an over-limit queue blocks issuance via the queue metric", async () => {
  const run = makeRun({ queue: 80, handler: 6, postWait: 500 });
  const report = analyseCapture(run);
  const policy = queuePolicy(50, { latency: 60000, exclusive: 60000, shared: 60000 });
  const decision = evaluateBudget(report, policy, draft);
  assert.equal(decision.status, "block");
  const finding = decision.reasons.find(item => item.code === "over-budget" && item.metric === "queue");
  assert.ok(finding, "expected a queue over-budget finding");
  assert.equal(finding.owner, "writing");
  assert.equal(finding.observed, 80);
  assert.equal(finding.limit, 50);
  assert.match(explainReason(finding), /writing queue 80\.0 ms exceeds 50 ms/);
  assert.equal(decision.queue.status, "block");
  await assert.rejects(issueEdition(draft, run, policy), /queue 80\.0 ms exceeds 50 ms/);
});

test("post-processor waiting never consumes queue quota and a small queue passes", () => {
  const run = makeRun({ queue: 2, handler: 4, postWait: 900 });
  const report = analyseCapture(run);
  assert.equal(report.rows[0].queue, 2);
  const decision = evaluateBudget(report, queuePolicy(10, { latency: 60000, exclusive: 60000, shared: 60000 }), draft);
  assert.equal(decision.status, "pass");
  assert.deepEqual(decision.reasons, []);
  assert.equal(decision.queue.status, "pass");
  const direct = evaluateQueueBudget(report, queuePolicy(10));
  assert.equal(direct.status, "pass");
});

test("a trusted queued edit without matching native dispatch evidence is 待补录 and holds issuance", async () => {
  // Modest application-clock timings so the only gate finding is the missing
  // native queue evidence (the queue itself cannot be measured without it).
  const run = makeRun({ native: null, queue: 2, handler: 4, postWait: 10 });
  const report = analyseCapture(run);
  assert.equal(report.rows[0].native, null);
  assert.equal(report.rows[0].queue, null);
  const policy = presetPolicy("editorial");
  const decision = evaluateBudget(report, policy, draft);
  assert.equal(decision.status, "hold");
  assert.deepEqual(decision.reasons.map(item => item.code), ["queue-evidence"]);
  const pending = decision.reasons.find(item => item.code === "queue-evidence");
  assert.ok(pending, "expected the 待补录 queue-evidence finding");
  assert.equal(pending.status, "hold");
  assert.equal(pending.owner, "writing");
  assert.deepEqual(pending.ids, [1]);
  assert.equal(pending.label, "待补录");
  assert.match(explainReason(pending), /待补录/);
  assert.match(explainReason(pending), /1/);
  assert.match(JSON.stringify(decision), /待补录/);
  assert.equal(decision.queue.status, "pending");
  assert.deepEqual(decision.queue.owners.map(item => item.status), ["pending", "pass", "pass"]);
  const audit = assessQueueBudget(report, policy);
  assert.equal(audit.status, "pending");
  assert.equal(audit.label, "待补录");
  await assert.rejects(issueEdition(draft, run, policy), /待补录/);
});

test("untrusted inputs stay outside the trusted-input queue accounting", () => {
  const run = makeRun({ native: null, trusted: false });
  const report = analyseCapture(run);
  const decision = evaluateBudget(report, presetPolicy("editorial"), draft);
  assert.equal(decision.queue.status, "pass");
  assert.ok(!decision.reasons.some(item => item.code === "queue-evidence"));
  // The edit is still held because it has no trusted confirmed result.
  assert.ok(decision.reasons.some(item => item.code === "unconfirmed-edit"));
});

test("queue assessment blocks on the owner peak and reports missing ids per owner", () => {
  const report = {
    id: "synthetic",
    rows: [
      { id: 1, owner: "writing", trusted: true, queue: 12 },
      { id: 2, owner: "writing", trusted: true, queue: 220 },
      { id: 3, owner: "structure", trusted: true, queue: null }
    ],
    owners: [
      { owner: "writing", queue: { max: 220 } },
      { owner: "structure", queue: { max: null } }
    ]
  };
  const policy = readPolicy({
    name: "synthetic queue",
    owners: {
      writing: { latency: 1000, exclusive: 1000, shared: 1000, queue: 100, minimum: 0 },
      structure: { latency: 1000, exclusive: 1000, shared: 1000, queue: 100, minimum: 0 },
      history: { latency: 1000, exclusive: 1000, shared: 1000, queue: 100, minimum: 0 }
    }
  });
  const audit = assessQueueBudget(report, policy);
  assert.equal(audit.status, "block");
  const block = audit.reasons.find(item => item.code === "over-budget" && item.metric === "queue");
  assert.equal(block.owner, "writing");
  assert.equal(block.observed, 220);
  const pending = audit.reasons.find(item => item.code === "queue-evidence");
  assert.equal(pending.owner, "structure");
  assert.deepEqual(pending.ids, [3]);
  // Block precedence over pending at the aggregate level.
  assert.equal(audit.owners.find(item => item.owner === "writing").status, "block");
  assert.equal(audit.owners.find(item => item.owner === "structure").status, "pending");
});

test("profiles define queue limits and readPolicy validates canonical and alias fields", () => {
  for (const id of ["editorial", "interactive", "rehearsal"]) {
    const policy = presetPolicy(id);
    for (const owner of ["writing", "structure", "history"]) {
      assert.ok(Number.isFinite(policy.owners[owner].queue) && policy.owners[owner].queue >= 0);
    }
  }
  const base = { latency: 1, exclusive: 1, shared: 1, minimum: 0 };
  const policy = readPolicy({
    name: "Q",
    owners: {
      writing: { ...base, queue: 12 },
      structure: { ...base, queue: 0 },
      history: { ...base, queue: 0 }
    }
  });
  assert.equal(policy.owners.writing.queue, 12);
  const aliased = readPolicy({
    name: "Q alias",
    owners: {
      writing: { ...base, inputQueue: 7 },
      structure: { ...base, queueing: 3 },
      history: { ...base, queue: 0 }
    }
  });
  assert.equal(aliased.owners.writing.queue, 7);
  assert.equal(aliased.owners.structure.queue, 3);
  assert.throws(
    () => readPolicy({ name: "Q", owners: { writing: { ...base }, structure: { ...base }, history: { ...base } } }),
    /Input queue/
  );
  assert.throws(
    () => readPolicy({ name: "Q", owners: { writing: { ...base, queue: 60001 }, structure: { ...base, queue: 0 }, history: { ...base, queue: 0 } } }),
    /Out-of-range/
  );
  assert.throws(() => presetPolicy("unknown-profile"), /Unknown budget profile/);
});

test("a matched short queue under the editorial preset authorizes the edition", async () => {
  const run = makeRun({ queue: 4, handler: 5, postWait: 40 });
  const policy = presetPolicy("editorial");
  const edition = await issueEdition(draft, run, policy);
  assert.equal(edition.approval.decision.status, "pass");
  assert.equal(edition.approval.decision.queue.status, "pass");
  assert.equal(edition.measurement.owners[0].queue.max, 4);
});
