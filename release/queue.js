// Input queue budget for the pre-release gate.
//
// The queue span is measured upstream of the processor: from the trusted input
// occurrence (operation.input.time on the DOM clock) to the native Event
// Timing entry's processingStart, i.e. the moment the browser starts
// dispatching the corresponding native event. Time spent inside the handler
// and every wait after processing begins (preview apply, animation frames) is
// deliberately outside this accounting window and must not consume queue
// quota.
//
// An edit that is subject to the queue check but has no bound native dispatch
// evidence cannot be measured: its assessment is "pending" (待补录) rather than
// pass or over-budget, and the release gate turns that into a hold.

export const QUEUE_METRIC = "queue";
export const QUEUE_PENDING_CODE = "queue-evidence";
export const QUEUE_PENDING_LABEL = "待补录";

export function queueRowsForOwner(report, owner) {
  return (report?.rows ?? []).filter(row => row.owner === owner);
}

// Assess one owner against its queue limit.
// Returns status "pass" | "block" | "pending". Block takes precedence when a
// measured peak exceeds the limit; missing native dispatch evidence for any
// trusted edit makes the owner pending otherwise.
export function assessOwnerQueue(owner, limits, report) {
  const rows = queueRowsForOwner(report, owner);
  const summary = report?.owners?.find(item => item.owner === owner) ?? null;
  const measured = rows.map(row => row.queue).filter(Number.isFinite);
  const observed = summary?.queue?.max
    ?? (measured.length ? Math.max(...measured) : null);
  const limit = Number.isFinite(limits?.queue) ? limits.queue : null;
  const missingIds = rows
    .filter(row => row.trusted === true && !Number.isFinite(row.queue))
    .map(row => row.id);

  let status = "pass";
  if (observed !== null && limit !== null && observed > limit) {
    status = "block";
  } else if (missingIds.length > 0) {
    status = "pending";
  }

  return {
    owner,
    metric: QUEUE_METRIC,
    status,
    label: status === "pending" ? QUEUE_PENDING_LABEL : null,
    observed,
    limit,
    checked: measured.length,
    total: rows.length,
    missingIds
  };
}

// Assess every policy owner and produce gate reasons in the shape used by
// evaluateBudget. The aggregate status mirrors the gate vocabulary but keeps
// the distinct "pending" outcome for evidence that must be supplemented.
export function assessQueueBudget(report, policy) {
  const owners = Object.entries(policy?.owners ?? {})
    .map(([owner, limits]) => assessOwnerQueue(owner, limits, report));
  const status = owners.some(item => item.status === "block")
    ? "block"
    : owners.some(item => item.status === "pending")
      ? "pending"
      : "pass";

  const reasons = [];
  for (const item of owners) {
    if (item.status === "block") {
      reasons.push({
        status: "block",
        code: "over-budget",
        owner: item.owner,
        metric: QUEUE_METRIC,
        observed: item.observed,
        limit: item.limit
      });
    } else if (item.status === "pending") {
      reasons.push({
        status: "hold",
        code: QUEUE_PENDING_CODE,
        owner: item.owner,
        metric: QUEUE_METRIC,
        ids: item.missingIds,
        observed: null,
        limit: item.limit,
        pending: true,
        outcome: "pending-recording",
        label: QUEUE_PENDING_LABEL
      });
    }
  }

  return { status, label: QUEUE_PENDING_LABEL, owners, reasons };
}

// Convenience alias for callers that think of this as the queue budget gate.
export const evaluateQueueBudget = assessQueueBudget;
export const evaluateQueue = assessQueueBudget;
