// Browser storage identities of karstbox: OPFS folders, locks, channels and preferences.
export const KARSTBOX_FOLDER_ROOT = "host-karstbox-folders";
/** Folder writer locks are not durable, so they carry the current `karst/` namespace. */
export const FOLDER_LOCK_PREFIX = "karst/folder/";
export const KARSTBOX_PI_AGENT_SUBDIRECTORY = "host-karstbox";
export const KARSTBOX_RESET_MARKER = ".host-karstbox-reset-pending";
/**
 * The OPFS-root record of the starter the origin's project was opened from, and the replay it was
 * loaded for: `{ "schema": KARSTBOX_PROJECT_SCHEMA, "starter": "<name>", "replay"?: "<name>" }`.
 */
export const KARSTBOX_PROJECT_RECORD = "host-karstbox-project.json";
export const KARSTBOX_PROJECT_SCHEMA = "karst.browser-project.v2";
/** The IndexedDB database of the guest's cookies that have an expiry (`web/preview.js`). */
export const KARSTBOX_GUEST_COOKIES = "karst_guest_cookies_v1";

export const KARSTBOX_TELEMETRY_PREFERENCE_KEY = "host-karstbox-telemetry";
export const KARSTBOX_RUNTIME_LOCK = "host-karstbox-runtime";
export const KARSTBOX_HANDOFF_CHANNEL = "host-karstbox";

export const KARSTBOX_HOME = "/home/karstbox";
export const KARSTBOX_PI_AGENT_DIRECTORY = `${KARSTBOX_HOME}/.pi/${KARSTBOX_PI_AGENT_SUBDIRECTORY}`;
/**
 * The project-relative storage-backed folder that holds the karstbox project's environment file
 * (Helm Secrets). The project root is `/workspace`.
 */
export const KARSTBOX_SECRETS_FOLDER = ".karst/state/secrets";
