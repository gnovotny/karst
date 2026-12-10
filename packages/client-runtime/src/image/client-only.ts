/**
 * Client-only rendering after hydration. The generated Helm root
 * reuses it.
 *
 * The server and a hydrating client render only `fallback`, so the placeholder markup is the same
 * on both sides and native hydration claims it like any other node. `children` render only after
 * the document's native hydration ended cleanly (`document-hydration.ts`, fed by the hydration
 * session's full outcome), and then render fresh, as after a CSR boot. Created during a later
 * claim (a Solid Frame), they render once that claim ended. With no hydration in progress (a CSR
 * document, or hydration already ended) the children render on mount. When hydration fails the
 * fallback stays: the boot reports KST_HYDRATION_FAILED and rolls the tree back.
 *
 * Isomorphic source: Solid's `Show` and a signal only, so the same module renders under Solid's
 * server build.
 */
import { createComponent, createSignal, Show, type Element as SolidElement } from "solid-js";
import { sharedConfig } from "solid-js/internal";
import { isServer } from "@solidjs/web";

import { documentHydrationPending } from "./document-hydration";

export interface ClientOnlyAfterHydrationProps {
  /** Rendered on the server and until hydration ends. It must render identically on both sides. */
  readonly fallback?: SolidElement;
  /** Rendered in the browser only, after hydration ended. */
  readonly children?: SolidElement;
}

export function ClientOnlyAfterHydration(props: ClientOnlyAfterHydrationProps): SolidElement {
  const pending = isServer ? undefined : documentHydrationPending();
  // A claim outside the document hydration (a later Solid Frame's `claimRender`) also sets
  // `sharedConfig.hydrating`; wait for it as Solid's own `clientOnly` does.
  const claiming = !isServer && pending === undefined && sharedConfig.hydrating;
  const [ready, setReady] = createSignal(!isServer && pending === undefined && !claiming);
  if (pending !== undefined) {
    void pending.then((ok) => {
      if (ok) setReady(true);
    });
  } else if (claiming) {
    // Solid can drain end callbacks from inside the claiming owner; write outside it.
    const release = () => {
      queueMicrotask(() => setReady(true));
    };
    const onHydrationEnd = sharedConfig.onHydrationEnd;
    if (onHydrationEnd === undefined) queueMicrotask(release);
    else onHydrationEnd(release);
  }
  return createComponent(Show, {
    get when() {
      return ready();
    },
    get fallback() {
      return props.fallback;
    },
    get children() {
      return props.children;
    },
  } as never);
}
