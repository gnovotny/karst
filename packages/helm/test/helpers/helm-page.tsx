// The real Helm on a project page in jsdom, fed by the fake conversations gateway: the shell's
// Studio aside holds the panel and the dock's host sits beside it (`project-shell-assets.ts`), so
// Helm integrates with the shell and mounts its dock. For tests and measurements of what a
// streamed event re-runs (BUGS #6621).
import { render } from "@solidjs/web";
import { flush } from "solid-js";

import { ClientOnlyAfterHydration } from "../../../client-runtime/src/image/client-only";
import { createConversationsChannel, setHelmPageChannel } from "@karst/chat/binding";
import type { PiEvent } from "@karst/chat/protocol";
import type { HelmState } from "@karst/chat/state";
import { createConversationSelection, createHelmRoot, setHelmPageSelection } from "../../src/panel";
import { FakeFeed, fakeHelmServer } from "../../../chat/test/helpers/fake-helm-server";

export interface HelmPage {
  /** The dock's host: it has children once the dock mounted. */
  readonly dockHost: HTMLElement;
  /** Streams `event` to conversation c1 as one stream read, then lets the page take it. */
  push(event: PiEvent): Promise<void>;
  dispose(): void;
}

/** jsdom has no layout: the dock's and the log's observers measure nothing. */
class NoLayoutObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): [] {
    return [];
  }
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve));

/** Mounts Helm with conversation c1 selected, its first snapshot `state`. */
export async function mountHelmPage(state?: HelmState): Promise<HelmPage> {
  for (const name of ["ResizeObserver", "IntersectionObserver"] as const)
    if (!(name in window))
      Object.defineProperty(window, name, { value: NoLayoutObserver, configurable: true });
  const server = fakeHelmServer();
  setHelmPageChannel(
    createConversationsChannel({
      fetch: server.fetch,
      clientId: () => "pbc1_0123456789abcdef0123456789abcdef",
    }),
  );
  setHelmPageSelection(createConversationSelection("c1"));
  const main = document.createElement("main");
  main.setAttribute("data-project-application", "");
  main.setAttribute("data-project-version", "v1");
  const mount = document.createElement("div");
  main.append(mount);
  const aside = document.createElement("aside");
  aside.setAttribute("data-helm-shell", "");
  aside.setAttribute("data-state", "open");
  aside.setAttribute("data-tab", "chat");
  const helm = document.createElement("div");
  helm.setAttribute("data-helm", "");
  aside.append(helm);
  const dockHost = document.createElement("div");
  dockHost.setAttribute("data-helm-dock", "");
  document.body.append(main, aside, dockHost);
  const Root = createHelmRoot(() => <p>the app</p>, undefined, ClientOnlyAfterHydration);
  const disposeRoot = render(() => <Root />, mount);
  for (let wait = 0; wait < 200 && server.streams.length === 0; wait += 1) {
    await tick();
    flush();
  }
  if (server.streams.length === 0) throw new Error("Helm requested no event stream");
  const feed = new FakeFeed("c1");
  if (state !== undefined) feed.state = state;
  server.stream().push(feed.snapshot());
  await tick();
  flush();
  return {
    dockHost,
    async push(event) {
      server.stream().push(feed.event(event));
      // One event per stream read, as the replay paces them; the page's reader flushes each.
      await tick();
      flush();
    },
    dispose() {
      disposeRoot();
      setHelmPageChannel(undefined);
      setHelmPageSelection(undefined);
      main.remove();
      aside.remove();
      dockHost.remove();
    },
  };
}

type Json = Record<string, unknown>;

/** Solid's flow components and the primitives' wrappers: they name no owner of Helm's. */
const WRAPPER =
  /^(Show|For|Index|Switch|Match|Dynamic|Polymorphic|provider|Errored|Portal|Loading)$|Root$/;

/** The components that own `node`, innermost first, wrappers included. */
export function componentsOf(node: unknown): string[] {
  const names: string[] = [];
  for (
    let owner = (node as { _parent?: unknown } | null)?._parent as Json | null | undefined;
    owner != null;
    owner = owner._parent as Json | null | undefined
  ) {
    const component = owner._component as { name?: string; fn?: { name?: string } } | undefined;
    const name = component?.name ?? component?.fn?.name;
    if (name) names.push(name);
  }
  return names;
}

/** The nearest component that owns `node` and is not a wrapper. */
export function ownerOf(node: unknown): string | undefined {
  return componentsOf(node).find((name) => !WRAPPER.test(name));
}

/**
 * A computation's three nearest components that are not wrappers, innermost last, then the
 * innermost component when it is one: `ChatComposer > ChatModelPicker ~ ButtonRoot`.
 */
export function ownersOf(node: unknown): string {
  const all = componentsOf(node);
  const names = all.filter((name) => !WRAPPER.test(name)).slice(0, 3);
  const innermost = all[0];
  const chain = names.reverse().join(" > ") || "(no component)";
  return innermost === undefined || names.at(-1) === innermost ? chain : `${chain} ~ ${innermost}`;
}
