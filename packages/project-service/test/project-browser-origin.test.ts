import { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import { PROJECT_BROWSER_PATHS_V1 } from "@karst/browser-shell/project-browser-protocol";
import { describe, expect, it } from "vitest";
import { request as httpRequest } from "node:http";

import {
  createProjectBrowserGateway,
  startProjectBrowserService,
} from "../src/project-browser-service.js";
import { createAuthoringEvents } from "../src/authoring-events.js";
import { reserveLoopbackPort } from "../src/local-process-lifecycle.js";

const local = "http://127.0.0.1:3000";
const preview = "https://preview.example.test";
function gateway(
  advertisedOrigin: string | undefined = preview,
  browserOrigin = local,
  bindHost?: string,
  karstbox?: { pageOrigin: string },
) {
  const bytes = (name: string) => new TextEncoder().encode(`/* ${name} */`);
  return createProjectBrowserGateway({
    events: createAuthoringEvents(() => undefined),
    browserOrigin,
    advertisedOrigin,
    bindHost,
    ...(karstbox === undefined ? {} : { karstbox }),
    shell: new ProjectShellAssets({
      javascript: bytes("javascript"),
      stylesheet: bytes("stylesheet"),
      uiStylesheet: bytes("uiStylesheet"),
      graphJavascript: bytes("export class Graph {}"),
      highlighterJavascript: bytes("highlighterJavascript"),
      sansFontLatin: new Uint8Array([1]),
      sansFontLatinExt: new Uint8Array([2]),
      programRuntimeJavascript: bytes("programRuntimeJavascript"),
    }),
  });
}
function incoming(origin: string, path = "/", init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("host", new URL(origin).host);
  return new Request(`${origin}${path}`, { ...init, headers });
}
async function bootstrapOrigin(response: Response) {
  const payload = /data-project-bootstrap>([^<]+)<\/script>/.exec(await response.text())?.[1];
  return payload === undefined ? undefined : JSON.parse(payload).browserOrigin;
}

describe("one advertised project browser origin", () => {
  it("marks the shell bootstrap karstbox only when the gateway runs under the karstbox profile", async () => {
    const bootstrapOf = async (selected: ReturnType<typeof gateway>) => {
      const html = await (await selected.handle(incoming(preview))).text();
      return JSON.parse(/data-project-bootstrap>([^<]+)<\/script>/.exec(html)![1]!) as Record<
        string,
        unknown
      >;
    };
    const bootstrap = await bootstrapOf(
      gateway(preview, local, undefined, { pageOrigin: "https://page.example.test" }),
    );
    expect(bootstrap.karstbox).toEqual({
      pageOrigin: "https://page.example.test",
      browserClientId: bootstrap.browserClientId,
    });
    expect(await bootstrapOf(gateway())).not.toHaveProperty("karstbox");
    for (const pageOrigin of [
      "",
      "https://page.example.test/",
      "https://page.example.test/web",
      "ftp://page.example.test",
    ]) {
      expect(() => gateway(preview, local, undefined, { pageOrigin })).toThrow(
        "page origin must be an exact HTTP or HTTPS origin",
      );
    }
  });

  it("serves the selected preview origin and both loopback names with corresponding bootstrap URLs", async () => {
    const selected = gateway();
    for (const origin of [preview, local, "http://localhost:3000"]) {
      const response = await selected.handle(incoming(origin));
      expect(response.status).toBe(200);
      expect(await bootstrapOrigin(response)).toBe(origin);
    }
  });

  it("refuses a third origin, mismatched host/URL, and cross-origin POST even on an exposed bind", async () => {
    const selected = gateway(preview, local, "0.0.0.0");
    const refused = [
      incoming("https://other.example.test"),
      incoming("http://rebind.example.test:3000"),
      incoming("http://preview.example.test"),
      new Request(`${preview}/`, { headers: { host: "localhost:3000" } }),
      incoming(preview, PROJECT_BROWSER_PATHS_V1.clientState, {
        method: "POST",
        headers: { origin: local },
      }),
      incoming(preview, PROJECT_BROWSER_PATHS_V1.clientState, { method: "POST" }),
    ];
    for (const request of refused) {
      const response = await selected.handle(request);
      expect(response.status).toBe(403);
      expect(await response.text()).toBe("project-origin-refused");
    }
    // Matching origin clears origin admission; the next independent client guard refuses it.
    expect(
      await (
        await selected.handle(
          incoming(preview, PROJECT_BROWSER_PATHS_V1.clientState, {
            method: "POST",
            headers: { origin: preview },
          }),
        )
      ).text(),
    ).toBe("project-client-refused");
  });

  it.each([
    "file:///tmp/preview",
    "https://preview.example.test/path",
    "https://user@preview.example.test",
    "https://preview.example.test?x=1",
  ])("refuses non-origin configuration %s", (value) =>
    expect(() => gateway(value)).toThrow(TypeError),
  );

  it("retains an HTTPS advertised origin across the internal HTTP listener", async () => {
    const port = await reserveLoopbackPort();
    const selected = gateway(preview, `http://127.0.0.1:${port}`);
    const running = await startProjectBrowserService({ gateway: selected, port });
    try {
      const html = await new Promise<string>((resolve, reject) => {
        const request = httpRequest(
          { host: "127.0.0.1", port, path: "/", headers: { host: new URL(preview).host } },
          (response) => {
            const parts: Buffer[] = [];
            response.on("data", (chunk) => parts.push(Buffer.from(chunk)));
            response.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
            response.on("error", reject);
          },
        );
        request.on("error", reject);
        request.end();
      });
      expect(running.browserUrl).toBe(preview);
      expect(await bootstrapOrigin(new Response(html))).toBe(preview);
    } finally {
      await running.close();
    }
  });
});
