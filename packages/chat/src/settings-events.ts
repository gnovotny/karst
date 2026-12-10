/** Document events between the Providers panel, Helm and the chat's model and route pickers. The names are the contract. */
export const OPEN_PROVIDERS_EVENT = "host:open-providers";
/**
 * Dispatched by the Providers panel after every successful snapshot read, and as
 * `announceKarstKeysChanged` by the conversation binding when a turn's key switch changed the
 * active Karst key and by a Karst tab after its add or remove.
 */
export const SETTINGS_CHANGED_EVENT = "host:settings-changed";

/** Announces that the saved Karst keys changed: settings views read again, with balances. */
export function announceKarstKeysChanged(): void {
  if (typeof document === "undefined") return;
  document.dispatchEvent(new CustomEvent(SETTINGS_CHANGED_EVENT, { detail: { karstKeys: true } }));
}

/** The settings change is a Karst key change (`announceKarstKeysChanged`): balances may differ. */
export function karstKeysChanged(event: Event): boolean {
  const detail: unknown = (event as CustomEvent).detail;
  return (
    typeof detail === "object" &&
    detail !== null &&
    "karstKeys" in detail &&
    detail.karstKeys === true
  );
}

// A Karst keys request (`requestOpenProviders({ karst: true })`) the Providers panel has not taken
// yet. A flag, not the event's detail: the integrated AI tab mounts its panel on first show, after
// the event, and takes the request as it mounts.
let karstRequested = false;

/**
 * Asks the page to open the Providers panel: a cancelable {@link OPEN_PROVIDERS_EVENT}, which a
 * listener that opens it cancels (`preventDefault`). False when nothing on the page opened it (a
 * page without Helm). `karst` also asks the panel to open its Karst row (`takeOpenProvidersKarst`).
 */
export function requestOpenProviders(options?: { readonly karst?: boolean }): boolean {
  karstRequested = options?.karst === true;
  const opened = !document.dispatchEvent(new Event(OPEN_PROVIDERS_EVENT, { cancelable: true }));
  if (!opened) karstRequested = false;
  return opened;
}

/** Whether an open request asked for the Karst row; true once per request. */
export function takeOpenProvidersKarst(): boolean {
  const requested = karstRequested;
  karstRequested = false;
  return requested;
}
