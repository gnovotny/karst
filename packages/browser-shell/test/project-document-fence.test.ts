// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import {
  blockPartialPreviewInteraction,
  enablePartialPreviewFenceV1,
} from "@karst/client-runtime/partial-preview-interaction";
import { elementProjectDocumentFence } from "../src/project-browser-client";

describe("application document and partial-preview inert owners", () => {
  beforeAll(() => enablePartialPreviewFenceV1(document));
  it.each(["document", "preview"])(
    "keeps the other owner inert when %s releases first",
    (first) => {
      document.body.innerHTML =
        '<aside data-helm-shell><button>Cancel</button></aside><main><button>App</button></main><div id="portal" inert></div>';
      const mount = document.querySelector("main")!;
      const fence = elementProjectDocumentFence(mount);
      const release = blockPartialPreviewInteraction(document, mount);
      try {
        fence.setFenced(true);
        fence.setFenced(true);
        if (first === "document") {
          fence.setFenced(false);
          expect(mount.hasAttribute("inert")).toBe(true);
          release();
        } else {
          release();
          expect(mount.hasAttribute("inert")).toBe(true);
          fence.setFenced(false);
        }
        expect(mount.hasAttribute("inert")).toBe(false);
        expect(document.querySelector("#portal")!.hasAttribute("inert")).toBe(true);
        expect(document.querySelector("aside")!.hasAttribute("inert")).toBe(false);
      } finally {
        release();
        fence.setFenced(false);
        document.body.textContent = "";
      }
    },
  );
  it("adopts initial bootstrap inertness while retaining an overlapping partial owner", () => {
    document.body.innerHTML = "<main inert></main>";
    const mount = document.querySelector("main")!;
    const release = blockPartialPreviewInteraction(document, mount);
    const fence = elementProjectDocumentFence(mount);
    try {
      fence.setFenced(true);
      fence.setFenced(false);
      expect(mount.hasAttribute("inert")).toBe(true);
      release();
      expect(mount.hasAttribute("inert")).toBe(false);
      fence.setFenced(true);
      expect(mount.hasAttribute("inert")).toBe(true);
      fence.setFenced(false);
      expect(mount.hasAttribute("inert")).toBe(false);
    } finally {
      release();
      fence.setFenced(false);
      document.body.textContent = "";
    }
  });
});
