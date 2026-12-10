// A composer store draft as a Solid value: the composer, the model picker
// and Helm's composer follow one conversation's draft through it. Plain TS without JSX.

import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";

import {
  chatComposerStore,
  type ChatComposerStore,
  type ChatDraft,
  type ChatDraftKey,
  type ChatSentMessage,
} from "./composer-store";

/**
 * The draft under `key` in the page's composer store, following `key`. Each change of that draft,
 * from any composer or writer on the page, is a new value.
 */
export function useChatDraft(key: Accessor<ChatDraftKey>): Accessor<ChatDraft> {
  return useStoreValue(key, (store, followed) => store.get(followed));
}

/** The messages `key`'s transcript shows as sent (`ChatComposerStore.sentIn`), following `key`. */
export function useChatSent(key: Accessor<ChatDraftKey>): Accessor<readonly ChatSentMessage[]> {
  return useStoreValue(key, (store, followed) => store.sentIn(followed));
}

/** Whether an attachment add is preparing in `key`'s draft (`ChatComposerStore.adding`), following `key`. */
export function useChatAdding(key: Accessor<ChatDraftKey>): Accessor<boolean> {
  return useStoreValue(key, (store, followed) => store.adding(followed));
}

function useStoreValue<T>(
  key: Accessor<ChatDraftKey>,
  read: (store: ChatComposerStore, key: ChatDraftKey) => T,
): Accessor<T> {
  const store = chatComposerStore();
  store.sync();
  // The store is plain: each change of the followed key bumps this signal.
  const [version, setVersion] = createSignal(0, { ownedWrite: true });
  const bump = (): void => {
    setVersion((value) => value + 1);
  };
  let followed: ChatDraftKey | undefined;
  let unsubscribe: (() => void) | undefined;
  const follow = (next: ChatDraftKey): void => {
    if (next === followed) return;
    unsubscribe?.();
    followed = next;
    unsubscribe = store.subscribe(next, bump);
    bump();
  };
  follow(untrack(key));
  createEffect(key, follow);
  onCleanup(() => unsubscribe?.());
  return createMemo((): T => {
    version();
    return read(store, key());
  });
}
