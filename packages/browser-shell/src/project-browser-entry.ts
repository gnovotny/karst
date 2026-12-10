import { startProjectBrowserDocument } from "./project-browser-client";
import { createBundledProjectReleaseInstaller } from "./project-browser-runtime-adapter";

void startProjectBrowserDocument(document, createBundledProjectReleaseInstaller).catch(
  (error: unknown) => {
    const mount = document.querySelector<HTMLElement>("[data-project-application]");
    if (mount !== null) {
      mount.dataset.projectState = "stopped";
      mount.textContent = error instanceof Error ? error.message : "project browser stopped";
    }
  },
);
