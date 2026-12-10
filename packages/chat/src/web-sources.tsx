// A reply's web search sources: the `karst-web-search` records on the conversation tree's current
// path (`webSources` in `protocol.ts`), matched to the transcript's assistant messages by their Pi
// message timestamp, and the Sources row that links them under the reply.
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { For } from "solid-js";

import type { HelmTreeV1, HelmWebSourceV1 } from "./protocol";
import type { HelmMessage } from "./state";

/**
 * Each search record's sources on the current path, by its reply's timestamp; the record nearest
 * the leaf wins a shared timestamp. The walk is bounded by the tree's size, so a cycle ends.
 */
export function webSourcesByReply(
  tree: HelmTreeV1 | null | undefined,
): ReadonlyMap<number, readonly HelmWebSourceV1[]> {
  const sources = new Map<number, readonly HelmWebSourceV1[]>();
  if (tree == null || tree.leafId === null) return sources;
  const byId = new Map(tree.entries.map((entry) => [entry.id, entry]));
  for (
    let entry = byId.get(tree.leafId), steps = 0;
    entry !== undefined && steps < byId.size;
    entry = entry.parentId === null ? undefined : byId.get(entry.parentId), steps += 1
  ) {
    const reply = entry.webSourcesReply;
    if (reply !== undefined && entry.webSources !== undefined && !sources.has(reply))
      sources.set(reply, entry.webSources);
  }
  return sources;
}

/** A transcript's lookup of its replies' web search sources (`messageWebSources`). */
export interface MessageWebSources {
  /** No record on the current path. Reads only the tree, so a streaming delta does not rerun it. */
  readonly empty: () => boolean;
  /** An assistant message's sources, by message key. */
  readonly of: (key: string) => readonly HelmWebSourceV1[] | undefined;
}

/**
 * The sources of each assistant message: the records' map is rebuilt per tree, the per-message map
 * per messages array (and only while some record exists). Both are kept in plain variables, since
 * an application's reactive journal hashes every memo's value.
 */
export function messageWebSources(
  messages: () => readonly HelmMessage[],
  tree: () => HelmTreeV1 | null | undefined,
): MessageWebSources {
  let replies: {
    readonly tree: HelmTreeV1 | null | undefined;
    readonly byReply: ReadonlyMap<number, readonly HelmWebSourceV1[]>;
  } | null = null;
  let messageSources: {
    readonly messages: readonly HelmMessage[];
    readonly byReply: ReadonlyMap<number, readonly HelmWebSourceV1[]>;
    readonly byKey: ReadonlyMap<string, readonly HelmWebSourceV1[]>;
  } | null = null;
  const byReplyOf = (): ReadonlyMap<number, readonly HelmWebSourceV1[]> => {
    const from = tree();
    if (replies === null || replies.tree !== from)
      replies = { tree: from, byReply: webSourcesByReply(from) };
    return replies.byReply;
  };
  return {
    empty: () => byReplyOf().size === 0,
    of: (key) => {
      const byReply = byReplyOf();
      if (byReply.size === 0) return undefined;
      const now = messages();
      if (messageSources?.messages !== now || messageSources.byReply !== byReply) {
        const byKey = new Map<string, readonly HelmWebSourceV1[]>();
        for (const message of now) {
          const sources = message.role === "assistant" ? byReply.get(message.timestamp) : undefined;
          if (sources !== undefined) byKey.set(message.key, sources);
        }
        messageSources = { messages: now, byReply, byKey };
      }
      return messageSources.byKey.get(key);
    },
  };
}

/** A source's link text: its host name without a leading `www.`. */
export function sourceHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** One source per host, its first: ten results from one site would read as ten identical links. */
export function sourcesByHost(sources: readonly HelmWebSourceV1[]): readonly HelmWebSourceV1[] {
  const hosts = new Set<string>();
  return sources.filter((source) => {
    const host = sourceHost(source.url);
    if (hosts.has(host)) return false;
    hosts.add(host);
    return true;
  });
}

/** The Sources row under a reply: each host once, opening its first source in a new tab, its title on hover. */
export function WebSourcesRow(props: {
  readonly sources: readonly HelmWebSourceV1[];
}): JSX.Element {
  return (
    <div
      data-helm-web-sources=""
      class="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-muted-foreground"
    >
      <span>Sources</span>
      <For each={sourcesByHost(props.sources)}>
        {(source) => (
          <a
            href={source.url}
            target="_blank"
            rel="noopener noreferrer"
            title={source.title ?? source.url}
            class="underline underline-offset-2 hover:text-foreground"
          >
            {sourceHost(source.url)}
          </a>
        )}
      </For>
    </div>
  );
}
