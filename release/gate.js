import { readPolicy } from "./policy.js";
import { assessQueueBudget, QUEUE_PENDING_LABEL } from "./queue.js";

export {
  assessQueueBudget,
  assessOwnerQueue,
  evaluateQueueBudget,
  evaluateQueue,
  QUEUE_PENDING_CODE,
  QUEUE_PENDING_LABEL
} from "./queue.js";

function reason(status, code, fields = {}) {
  return { status, code, ...fields };
}

function inspectOwner(owner, limits, summary) {
  const results = [];
  const count = summary?.complete ?? 0;
  if (count < limits.minimum) {
    results.push(reason("hold", "sample-count", {
      owner,
      observed: count,
      limit: limits.minimum
    }));
  }
  if (!summary) {
    return results;
  }
  const measures = {
    latency: summary.latency.p95,
    exclusive: summary.exclusive.max,
    shared: summary.shared.max
  };
  for (const [metric, observed] of Object.entries(measures)) {
    if (observed !== null && observed > limits[metric]) {
      results.push(reason("block", "over-budget", {
        owner,
        metric,
        observed,
        limit: limits[metric]
      }));
    }
  }
  return results;
}

export function evaluateBudget(report, input, document) {
  const policy = readPolicy(input);
  const reasons = [];
  let queueAssessment = null;
  if (!report) {
    reasons.push(reason("hold", "no-recording"));
  } else {
    if (report.state !== "sealed") {
      reasons.push(reason("hold", "still-recording"));
    }
    if (report.documentId !== document.id || report.lastRevision !== document.revision) {
      reasons.push(reason("hold", "different-revision"));
    }
    if (report.lost > 0) {
      reasons.push(reason("hold", "lost-records", { observed: report.lost }));
    }
    if (!report.capabilities.longtask || !report.capabilities.event) {
      reasons.push(reason("hold", "missing-observer"));
    }
    if (!report.rows.length) {
      reasons.push(reason("hold", "empty-recording"));
    }
    const incomplete = report.rows.filter(row => !row.complete);
    if (incomplete.length) {
      reasons.push(reason("hold", "unconfirmed-edit", {
        ids: incomplete.map(row => row.id)
      }));
    }
    for (const [owner, limits] of Object.entries(policy.owners)) {
      const summary = report.owners.find(item => item.owner === owner);
      reasons.push(...inspectOwner(owner, limits, summary));
    }
    // Dedicated input-queue budget: measured queue peaks block on over-limit,
    // trusted edits without a matching native dispatch record come back 待补录.
    queueAssessment = assessQueueBudget(report, policy);
    reasons.push(...queueAssessment.reasons);
  }
  const blocked = reasons.some(item => item.status === "block");
  return {
    status: blocked ? "block" : reasons.length ? "hold" : "pass",
    policy: policy.name,
    evidence: report?.id ?? null,
    revision: document.revision,
    reasons,
    queue: queueAssessment
  };
}

export function explainReason(item) {
  switch (item.code) {
    case "sample-count":
      return item.owner + " needs " + item.limit + " completed edits; found " + item.observed;
    case "over-budget":
      return item.owner + " " + item.metric + " " + item.observed.toFixed(1) +
        " ms exceeds " + item.limit + " ms";
    case "lost-records":
      return item.observed + " evidence entries were dropped";
    case "unconfirmed-edit":
      return "No trusted, confirmed result for edits " + item.ids.join(", ");
    case "queue-evidence": {
      const list = item.ids.join(", ");
      const verb = item.ids.length === 1 ? "lacks" : "lack";
      const noun = item.ids.length === 1 ? "edit" : "edits";
      return item.owner + " input queue result is " + QUEUE_PENDING_LABEL +
        ": " + noun + " " + list + " " + verb +
        " a matching native dispatch (Event Timing) record";
    }
    case "different-revision":
      return "The current draft differs from the recording end revision";
    case "still-recording":
      return "Finish recording before issuing an edition";
    case "missing-observer":
      return "This recording lacks native event or long-task observation";
    case "empty-recording":
      return "The recording contains no manuscript changes";
    case "no-recording":
      return "Record a manuscript edit to check the release budget";
    default:
      throw new Error("Unknown budget finding " + item.code);
  }
}
