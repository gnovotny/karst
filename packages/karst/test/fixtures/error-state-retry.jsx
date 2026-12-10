// Bundled with stock Solid and Router by `error-state-retry.test.ts`: a page as an export runs it,
// whose Router query fails once inside a native Errored with the catalog's ErrorState. Plain JSX:
// this package has no Solid JSX types to check it with.
import { createRouter, memoryHistory, query } from "@solidjs/router";
import { render } from "@solidjs/web";
import { createMemo, Errored, flush, Loading } from "solid-js";

import { ErrorState } from "../../../catalog/src/solid/composite/error-state";

const probe = { answers: false, fetches: 0, flush };
const rows = query(async (key) => {
  probe.fetches += 1;
  await Promise.resolve();
  if (!probe.answers) throw new Error("offline");
  return [`row ${key}`];
}, "rows");

const Page = () => {
  const loaded = createMemo(() => rows("k"));
  return (
    <Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}>
      <Loading fallback={<p>loading</p>}>
        <p id="rows">{loaded().join()}</p>
      </Loading>
    </Errored>
  );
};
const Router = createRouter({
  history: memoryHistory("/"),
  routes: [{ path: "/", component: Page }],
});
render(() => <Router />, document.getElementById("app")!);
globalThis.errorStateRetry = probe;
