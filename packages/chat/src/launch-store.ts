// The launch selection (`/__karst/settings/launch`): the model, route and instruction sets a new
// chat starts with, which the composer's model, route and instruction-set pickers read. The page's
// store is shared by every picker on the page (both composers), so reads made together are one
// request; its last answer is kept for this tab, so a reload renders the pickers from it before the
// first read lands. Plain TS without JSX.

import { settingsPageChannel, type SettingsChannel } from "./settings-channel";
import { SETTINGS_CHANGED_EVENT } from "./settings-events";
import { parseSettingsLaunchV1, type SettingsLaunchV1 } from "./settings-protocol";
import { createTabStorage } from "./tab-storage";

/** The page store's last launch answer. Shared by an opener's tabs, like model names. */
export const LAUNCH_STORAGE_KEY = "karst.chat.launch.v2";
const storage = createTabStorage([]);

export interface LaunchStore {
  /** The last answer: this page's, else the one this tab kept (page store only); null before either. */
  last(): SettingsLaunchV1 | null;
  /**
   * Reads the launch selection. A read in flight that started after the last settings change
   * (`SETTINGS_CHANGED_EVENT`) is joined rather than repeated.
   */
  read(): Promise<SettingsLaunchV1>;
}

function kept(): SettingsLaunchV1 | null {
  try {
    const text = storage.read(LAUNCH_STORAGE_KEY);
    return text === null ? null : parseSettingsLaunchV1(JSON.parse(text));
  } catch {
    return null;
  }
}

function createLaunchStore(settings: SettingsChannel, keep: boolean): LaunchStore {
  let last = keep ? kept() : null;
  // Registered when the first picker asks for the store, before that picker's own listener, so a
  // picker's re-read on the event never joins a read that started before the change.
  let generation = 0;
  if (typeof document !== "undefined")
    document.addEventListener(SETTINGS_CHANGED_EVENT, () => {
      generation += 1;
    });
  let flight:
    | { readonly generation: number; readonly reply: Promise<SettingsLaunchV1> }
    | undefined;
  return {
    last: () => last,
    read() {
      if (flight !== undefined && flight.generation === generation) return flight.reply;
      const reply = settings.readLaunch().then((launch) => {
        last = launch;
        if (keep) storage.write(LAUNCH_STORAGE_KEY, JSON.stringify(launch));
        return launch;
      });
      const current = { generation, reply };
      flight = current;
      const done = (): void => {
        if (flight === current) flight = undefined;
      };
      reply.then(done, done);
      return reply;
    },
  };
}

let page: LaunchStore | undefined;
const stores = new WeakMap<SettingsChannel, LaunchStore>();

/** The store for `settings`; without one, the page's, read through the page's settings channel. */
export function launchStore(settings?: SettingsChannel): LaunchStore {
  if (settings === undefined) return (page ??= createLaunchStore(settingsPageChannel(), true));
  let store = stores.get(settings);
  if (store === undefined) {
    store = createLaunchStore(settings, false);
    stores.set(settings, store);
  }
  return store;
}
