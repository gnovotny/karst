// Login-required state. While no provider has a credential and a model to run, the panel does not
// start a turn: it shows the pointer to the dock's Connect tab instead of the composer
// (`connect-provider.tsx`). The service decides it (`providerLoginRequired`) and reports it in the
// launch reply, which this reads through the page's launch store, so the pickers and this check
// make one request. A login saves no model: the launch takes the service's default for the
// signed-in provider until the person chooses one.

import { createSignal, onCleanup, type Accessor } from "solid-js";

import { launchStore } from "@karst/chat/launch-store";
import type { SettingsChannel } from "@karst/chat/settings-channel";
import { SETTINGS_CHANGED_EVENT } from "@karst/chat/settings-events";
import { HELM_LOGIN_REQUIRED_ATTRIBUTE } from "@karst/client-runtime/helm-document";

/**
 * True while the last launch reply said a login is required; a failed read keeps the last answer.
 * Before the first reply: the answer this tab kept, else the document's mark that the service sees
 * no credential source (`HELM_LOGIN_REQUIRED_ATTRIBUTE` on Helm's aside).
 */
export function createProviderLogin(settings?: SettingsChannel): Accessor<boolean> {
  // Without a document (a render outside the page) there is no launch reply to read.
  if (typeof document === "undefined") return () => false;
  const store = launchStore(settings);
  const kept = store.last();
  const [loginRequired, setLoginRequired] = createSignal(
    kept === null
      ? document.querySelector(`[${HELM_LOGIN_REQUIRED_ATTRIBUTE}]`) !== null
      : kept.loginRequired === true,
  );
  let disposed = false;
  // Only the newest read answers: one started before a settings change may land after its re-read.
  let latest = 0;
  const read = (): void => {
    const sequence = (latest += 1);
    store.read().then(
      (launch) => {
        if (!disposed && sequence === latest) setLoginRequired(launch.loginRequired === true);
      },
      () => undefined,
    );
  };
  document.addEventListener(SETTINGS_CHANGED_EVENT, read);
  onCleanup(() => {
    disposed = true;
    document.removeEventListener(SETTINGS_CHANGED_EVENT, read);
  });
  read();
  return loginRequired;
}
