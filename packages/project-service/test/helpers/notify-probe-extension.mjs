// Test-only Pi extension for the real-Pi assistant test: calls `ctx.ui.notify` from a `tool_call`
// handler, the same API and hook the Karst extension uses for its source-fence notice
// (`packages/cli/src/project/pi-mcp-extension.ts`), whose trigger needs an unsettled mutation.
export default function notifyProbe(pi) {
  pi.on("tool_call", (event, ctx) => {
    ctx.ui.notify(`notify probe saw ${event.toolName}`, "info");
  });
}
