# Reuse and skip rules

Read this before adding a cache, a reuse path or a rule that skips work for some kind of edit. These rules replace the
stop rules of the foundations synthesis design §4 (`[HUMAN]` 2026-11-16).

**Warm = cold.** A warm result is one derived from an earlier result plus an edit. A cold result is one derived from the
same source with nothing reused. Every reuse must give the cold result: the same verdict, the same diagnostics and the
same ids. A warm path that accepts what cold refuses breaks "never silently succeed wrong"; one that refuses what cold
accepts is a wrong refusal.

## Hard rule: a skip rule ships with a warm = cold test

A skip rule says "this edit cannot have changed X, so X is kept". The server analysis cutoff and the server artifact
carry-over are examples. Every new or changed skip rule comes with a test that, for each shape it skips:

1. runs the edit warm;
2. derives the same source cold (a fresh opening or a forced recovery);
3. compares the verdict and diagnostics and the ids the rule kept.

Example: the 2026-11-16 KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE fix. A client-only edit that added a `globalThis` write was carried by the server
skip rule and accepted warm, while cold refused KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE. The tests in `project-preparation-typecheck-order.test.ts`
run that edit warm and cold. This applies at every stage, not only on the server.

## Guideline: prefer fixing the shape to adding a keyed cache

A keyed reuse layer is a side store that remembers results by key so a later step can skip work. Examples are the
removed T6 donors, the request ledger and verdict replays. Each one needs its own audit, and each has been a source of
warm ≠ cold bugs. Before adding one, check whether the work can follow the data instead: a step continuing from the
previous step's state, as chained preparation and chained style do. When a cache is still the right call, its change
states what work it removes and carries a warm = cold test under the hard rule above. Decide case by case.
