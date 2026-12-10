// The separate-origin preview host handshake; both layouts use the same persistent owner implementation.
import { createPreviewHost } from "./preview-host.js";
const expectedParentOrigin = new URLSearchParams(globalThis.location.search).get("parentOrigin");
// Served from the preview root itself, beside the Service Worker.
const host = createPreviewHost(globalThis, "separate", new URL("./", import.meta.url).pathname);
globalThis.addEventListener("message", (event) => {
  if (
    event.data?.type !== "karst-preview:http-host-connect" ||
    !expectedParentOrigin ||
    event.origin !== expectedParentOrigin ||
    event.source !== globalThis.parent
  )
    return;
  const connection = event.ports[0];
  if (!connection) return;
  void connect(connection);
});
async function connect(connection) {
  try {
    await host.ready();
    connection.addEventListener("message", (event) =>
      host.postMessage(event.data, [...event.ports]),
    );
    connection.start();
    connection.postMessage({ type: "karst-preview:http-host-ready" });
  } catch (error) {
    connection.postMessage({
      type: "karst-preview:http-host-error",
      error: error instanceof Error ? error.message : String(error),
    });
    connection.close();
  }
}
