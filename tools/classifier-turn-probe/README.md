# Classifier turn probe

Measures serving's main thread during Helm classifier turns. A ui-demo project runs from this
checkout's source in `worker` boundary mode, so serving is the probe's main thread and authoring is
its Worker. A scripted System One server in the driver answers the classifier's questions. No
model, network or API key is used.

Setup, once per checkout:

```sh
pnpm install --frozen-lockfile --offline
pnpm test:fixture:project-service-runtime
```

Run, from the repository root:

```sh
node --import tsx tools/classifier-turn-probe/driver.mjs element 4          # timing run
node --import tsx tools/classifier-turn-probe/driver.mjs element 4 profile  # with CPU profiles
node tools/classifier-turn-probe/longest-block.mjs <turn-N.cpuprofile>     # a profile's longest block
```

- `kind` is `element` (relabels the cards page's Copy Link button, alternating each turn),
  `construction` (adds a badge to the cards page) or `collection` (adds a notes collection).
- `PROBE_MODE=direct` runs serving and authoring on one thread. `PROBE_TRACE=1` adds each turn's
  classifier trace to the results.
- Output goes to `.karst/performance-work/classifier-turn-probe/<kind>-<time|prof>-<ms>/`:
  `results.json` (one row per window), `questions.jsonl` (each scripted request and answer) and,
  with `profile`, `turn-N.cpuprofile`. The driver also prints each row to stderr.

Each row is one window. The `idle` window comes first, then one window per turn. A turn's window
runs from the send to the turn's record. The row's fields:

- `mainCpuMs`: main-thread CPU time (`/proc/self/task/<pid>/schedstat`).
- `eldMaxMs`, `eldP99Ms`: event-loop delay at 1 ms resolution. `eldMaxMs` is the longest block.
- `load1`, `loadAtBegin`: the one-minute load average.
- `next`, `summary`, `diagnostic`: the turn's outcome.

The CPU profile samples the main isolate every 100 µs and inflates the block it measures. Read
`eldMaxMs` from timing runs only.
