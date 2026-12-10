// A karstbox start against `karst create --no-native-filesystem` of the same starter: the project
// state and configuration authoring reads must be the same, or a replay that passes the native
// release check (design `karstbox-replays.md` D9) can fail in karstbox.
import { expect, it } from "vitest";

import { embeddedTemplate, starterFiles } from "../../../cli/src/create-templates.js";
import {
  readStarter,
  starterNames,
  withStarterConfiguration,
} from "../../../catalog/src/starters.js";
import { STARTER_BUNDLE_FILES } from "@karst/os/browser-layout";
import { CHECKOUT_STARTERS } from "../../src/starter-bundles.js";

/**
 * The project state files `karst create` writes that a karstbox start does not, each with what
 * stands in for it there.
 */
const KARSTBOX_START_EXCEPTIONS: Readonly<Record<string, string>> = {
  // `recordedStarterPlaceholders` and `untouchedStarterReader` (project-starter.ts) read the opening's
  // starter and files when the project has no record.
  ".karst/starter.json": "the opening's starter",
};

/** The image's project tree: the history-sourced template with no starter (`build-payload.mjs`). */
const imageTree = embeddedTemplate("starter", "0.0.0", "npm", "0.0.0", undefined, [], false, null);
const imageConfiguration = imageTree.files.find((file) => file.path === "karst.config.json")!;

it.each(starterNames(CHECKOUT_STARTERS))(
  "a karstbox start of the %s starter writes every project state file karst create does, and its configuration",
  (name) => {
    const starter = readStarter(name, CHECKOUT_STARTERS);
    const created = starterFiles(starter, false);
    const bundled = new Set(Object.values(STARTER_BUNDLE_FILES).map((path) => path.slice(1)));
    const missing = created
      .map((file) => file.path)
      .filter((path) => path.startsWith(".karst/") || path === "karst.config.json")
      .filter((path) => !bundled.has(path) && KARSTBOX_START_EXCEPTIONS[path] === undefined);
    expect(missing).toEqual([]);
    // The bundle's configuration is the image's with the starter's routing and settings
    // (`ensureStarterBundle`), which must be the configuration `karst create` writes.
    expect(JSON.parse(withStarterConfiguration(imageConfiguration.content, starter))).toEqual(
      JSON.parse(created.find((file) => file.path === "karst.config.json")!.content),
    );
  },
);
