const optionValues = Object.freeze({
  "--abort-on-uncaught-exception": false,
  "--insecure-http-parser": false,
  "--max-http-header-size": 16 * 1024,
  "--use-env-proxy": false,
  // Select upstream's AsyncContextFrame AsyncLocalStorage implementation
  // (lib/internal/async_local_storage/async_context_frame.js) over the legacy
  // async_hooks path. The frame's cross-continuation propagation — which V8
  // normally provides via getContinuationPreservedEmbedderData — is supplied
  // here only for timers, microtasks and nextTick, through the async_context_frame
  // binding holder; not across `await` or `.then`.
  // Matches upstream's default (node_options.h: true).
  "--async-context-frame": true,
  // `lib/net.js`'s connect defaults (`net.getDefaultAutoSelectFamily*`), as Node 26's.
  "--network-family-autoselection": true,
  "--network-family-autoselection-attempt-timeout": 500,
  // `internal/process/warning`: no warning is disabled or redirected to a file.
  "--disable-warning": [],
  "--diagnostic-dir": "",
  "--redirect-warnings": "",
});

export function getOptionValue(name) {
  return optionValues[name];
}

export function getCLIOptionsInfo() {
  return {};
}

export function getOptionsAsFlagsFromBinding() {
  return [];
}

export function getAllowUnauthorized() {
  return false;
}

export function getEmbedderOptions() {
  return {};
}

export function generateConfigJsonSchema() {
  return {};
}

export function refreshOptions() {}

export default {
  getCLIOptionsInfo,
  getOptionValue,
  getOptionsAsFlagsFromBinding,
  getAllowUnauthorized,
  getEmbedderOptions,
  generateConfigJsonSchema,
  refreshOptions,
};
