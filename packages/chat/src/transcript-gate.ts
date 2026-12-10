// When an application transcript may render. Plain TS without
// JSX, so the client-executor hydration test bundles this exact code.
//
// `karst/chat`'s `<ChatRoot>` renders an empty `Show` on the server and while Solid claims
// server nodes: content created then would look for nodes that do not exist. Each transcript asks
// once, when it is created, as the served library's `ClientOnlyAfterHydration` does:
// - created while Solid claims (the document's hydration, an island's, or a later claim such as a
//   Solid Frame's claimed render): wait for Solid's hydration end, which comes after the root
//   pass and every streamed boundary and claim hold. Nothing else on the page needs to report it,
//   so a document without the generated Helm root opens its chats as one with it does.
// - otherwise (a CSR document, or hydration already ended): render at once.
import { createSignal, isHydrating, sharedConfig, type Accessor } from "solid-js";

const always: Accessor<boolean> = () => true;

/**
 * Runs `fn` now when nothing hydrates, else once all hydration ended. A separate root rendered
 * while Solid claims would look for server nodes instead of creating its own.
 */
export function afterHydration(fn: () => void): void {
  const onHydrationEnd = sharedConfig.onHydrationEnd;
  if (!isHydrating()) fn();
  else if (onHydrationEnd === undefined) queueMicrotask(fn);
  else
    onHydrationEnd(() => {
      queueMicrotask(fn);
    });
}

/** Called once per transcript at its creation: reactive, whether it may render its content now. */
export function transcriptReadiness(): Accessor<boolean> {
  if (!isHydrating()) return always;
  const [ready, setReady] = createSignal(false, { ownedWrite: true });
  // Solid can drain end callbacks from inside the claiming owner; write outside it.
  afterHydration(() => {
    setReady(true);
  });
  return ready;
}
