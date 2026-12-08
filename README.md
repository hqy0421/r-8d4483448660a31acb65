# InputSpan

InputSpan records document edits in a local Chromium browser. An editor can inspect which command caused each revision, what main-thread cost it was exposed to, and the browser callbacks that followed the preview update. The release reviewer can issue a JSON edition only after the current revision meets the selected interaction budget.

## Windows setup

Use Node.js 22.13 or later, npm, and an installed Chromium browser. The project has no npm package dependencies. The included lockfile records the package and Node requirement.

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd start
```

Open http://127.0.0.1:4173 in Chrome or Edge. The server listens only on the local loopback interface. Set `PORT` to change the port or `INPUTSPAN_WEB_ROOT=dist` to serve the checked build. Build output contains the local ESM graph, sample manuscripts and an asset manifest with SHA-256 digests.

## Try an editorial recording

1. Open **Field notes** for a small document or **Survey ledger** for a 432-block proof with heavier indexing work. Set **Release profile** to **Capture rehearsal** for this walkthrough.
2. Choose **Start recording**, type a character into the active block, cycle the heading and undo that change. The editor also supports split, join, move and passage search. Use Ctrl+Enter to split and Ctrl+Z or Ctrl+Y to navigate history.
3. Choose **Finish recording**. In **Interaction evidence**, select a command to inspect input delay, handler timing, the following preview callback, and any overlapping task or animation-frame entries. A shared time span can be visible to multiple operations. The total reports its union once.
4. Open **Adjust owner limits** and lower the writing result limit to zero. The budget blocks issuance. Restore a higher limit and choose **Issue edition** to download the current version and its approval. An additional edit makes the old evidence stale.
5. Open a recording from **Local archive** to download the evidence or compare it with a second completed recording. The archive is held in IndexedDB for the loopback origin.

## Input queue budget

Each owner budget also carries an **Input queue to processing start (ms)** limit. The queue accounting window runs from the trusted input occurrence (`Event.timeStamp` on the DOM clock, retained from the matching key/before-input event when needed) to the bound native Event Timing entry's `processingStart` — the moment the browser starts dispatching that event. Time spent inside the manuscript handler and every wait after processing began (preview apply, the next animation callback) is excluded, so a fast processor with a long main-thread queue still blocks issuance when the queue peak exceeds the limit.

A trusted edit that cannot be paired with a corresponding native dispatch record has no measurable queue span: the gate reports `queue-evidence` with the result **待补录** (pending evidence supplementation) and holds issuance rather than guessing a value. Untrusted or synthetic inputs are outside the trusted-input accounting. The budget table shows the per-owner peak queue alongside the other measures, and the evidence pane lists each edit's queue span.

## Run the native checks

```powershell
npm.cmd test
npm.cmd run build
npm.cmd run test:browser
```

The browser test launches a real installed Chromium in a fresh profile and sends keyboard and pointer input through the local DevTools protocol. It opens the built app on an ephemeral loopback port and applies 4× CPU throttling to make long-task observation reproducible. Set `CHROME_PATH` for a nonstandard installation. The default evidence path is `.inputspan-run/browser-evidence.json`. Set `INPUTSPAN_EVIDENCE` to select its output path.

The preview observation uses a second `requestAnimationFrame` callback after applying the DOM update. It is a presentability proxy, with elapsed values that depend on the current system. Chromium Event Timing can omit short events and quantizes eligible durations. Long Tasks omits tasks below its reporting threshold. A missing short record does not imply zero work. The signed-off edition includes SHA-256 content and evidence fingerprints for local inspection.
