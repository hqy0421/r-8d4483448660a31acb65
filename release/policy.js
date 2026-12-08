const ownerNames = ["writing", "structure", "history"];
const limitFields = ["latency", "exclusive", "shared", "queue"];
const fieldNames = [...limitFields, "minimum"];

export const policyFields = Object.freeze({
  latency: "End-to-end p95 (ms)",
  exclusive: "Exclusive long-task peak (ms)",
  shared: "Shared long-task exposure peak (ms)",
  queue: "Input queue to processing start (ms)",
  minimum: "Minimum completed edits"
});

// Profile arrays follow fieldNames order: latency, exclusive, shared, queue, minimum.
// The queue limit covers only the wait from the trusted input timestamp to the
// native event's processingStart; handler work and post-processing preview waits
// never consume it.
const profiles = {
  editorial: {
    name: "Editorial review",
    writing: [180, 100, 120, 50, 1],
    structure: [240, 150, 150, 80, 0],
    history: [180, 100, 120, 50, 0]
  },
  interactive: {
    name: "Interactive release",
    writing: [100, 50, 65, 25, 2],
    structure: [150, 90, 85, 40, 1],
    history: [100, 50, 65, 25, 1]
  },
  rehearsal: {
    name: "Capture rehearsal",
    writing: [1500, 1200, 1200, 1500, 1],
    structure: [1500, 1200, 1200, 1500, 0],
    history: [1500, 1200, 1200, 1500, 0]
  }
};

export function profileNames() {
  return Object.entries(profiles).map(([id, value]) => ({ id, name: value.name }));
}

export function presetPolicy(id) {
  if (!Object.hasOwn(profiles, id)) {
    throw new RangeError("Unknown budget profile");
  }
  const preset = profiles[id];
  const owners = {};
  for (const owner of ownerNames) {
    owners[owner] = Object.fromEntries(fieldNames.map((field, index) => {
      return [field, preset[owner][index]];
    }));
  }
  return readPolicy({ name: preset.name, owners });
}

function readLimit(value, field) {
  const upper = field === "minimum" ? 4000 : 60000;
  if (!Number.isFinite(value) || value < 0 || value > upper) {
    throw new RangeError("Out-of-range " + policyFields[field]);
  }
  if (field === "minimum" && !Number.isInteger(value)) {
    throw new RangeError("Sample count must be a whole number");
  }
  return value;
}

export function readPolicy(input) {
  if (typeof input?.name !== "string" || !input.name.trim()) {
    throw new TypeError("A named budget is required");
  }
  const owners = {};
  for (const owner of ownerNames) {
    const limits = input.owners?.[owner];
    if (!limits) {
      throw new TypeError("Budget missing for " + owner);
    }
    const checked = {};
    for (const field of fieldNames) {
      // The queue field is the canonical name; tolerate the descriptive aliases
      // some evidence packs use for the same input-queue budget.
      const raw = field === "queue"
        ? (limits.queue ?? limits.inputQueue ?? limits.queueing)
        : limits[field];
      checked[field] = readLimit(raw, field);
    }
    owners[owner] = checked;
  }
  return { name: input.name.trim().slice(0, 80), owners };
}
