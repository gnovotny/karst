/**
 * The start-mode modules `@solidjs/vite-plugin` 3.0.1 generates for a production build
 * (`dist/esm/index.mjs`: `startServe`'s `generatedEntryServerCode`, `generatedEntryClientCode`,
 * `documentShellCode`, `errorBoundaryCode`, `serverSetupHandlerCode` and `handlerModuleCode`, and
 * the server-functions plugin's `clientRuntimeCode` and `handlerModuleCode`), copied with the
 * build's settings folded in: generated entries, the production error boundary on, no dev toolbar,
 * server components or `serverRenderSetup`, the `/_server` endpoint, render mode `stream`.
 * `clientMode` is the export's `ssr: false`. MIT License, Copyright (c) 2020-2026 Alexandre
 * Mouton-Brady and Solid contributors.
 */

export const ENTRY_SERVER_ID = "virtual:solid-ssr-entry-server.tsx";
export const ENTRY_CLIENT_ID = "virtual:solid-ssr-entry-client.tsx";
export const DOCUMENT_ID = "virtual:solid-ssr-document.tsx";
export const ERROR_BOUNDARY_ID = "virtual:solid-ssr-error-boundary.tsx";
export const MANIFEST_ID = "virtual:solid-manifest";
export const HANDLER_ID = "virtual:solid-ssr-handler";
export const HANDLER_IMPL_ID = "virtual:solid-ssr-handler-impl";
export const SERVER_FUNCTION_HANDLER_ID = "virtual:solid-server-function-handler";
export const SERVER_FUNCTION_MANIFEST_ID = "virtual:solid-server-function-manifest";
export const CLIENT_RUNTIME_ID = "virtual:solid-server-functions-client";
const STORAGE_SOURCE = "@solidjs/web/storage";
const RUNTIME = "@solidjs/web/server-functions";
export const BUILD_HEADER = "X-Server-Function-Build";
export const ENDPOINT = "/_server";

const errorBoundaryImport = [
  `import { DefaultErrorBoundary } from ${JSON.stringify(ERROR_BOUNDARY_ID)};`,
];

function documentTree(root: string): string[] {
  return [
    `  <DefaultErrorBoundary>`,
    `    <Document>`,
    `      <DefaultErrorBoundary>`,
    `        <${root} />`,
    `      </DefaultErrorBoundary>`,
    `    </Document>`,
    `  </DefaultErrorBoundary>`,
  ];
}

export function entryServerCode(clientMode: boolean, app: string): string {
  if (clientMode)
    return [
      `import { renderToStream } from '@solidjs/web';`,
      `import manifest from ${JSON.stringify(MANIFEST_ID)};`,
      `import Document from ${JSON.stringify(DOCUMENT_ID)};`,
      ...errorBoundaryImport,
      ``,
      `export function render(request, context) {`,
      `  return renderToStream(() => (`,
      `  <DefaultErrorBoundary>`,
      `    <Document />`,
      `  </DefaultErrorBoundary>`,
      `  ), { manifest });`,
      `}`,
    ].join("\n");
  const streamOptions = `{ manifest, nonce: getRequestEvent()?.nonce, signal: getRequestEvent()?.request.signal }`;
  return [
    `import { renderToStream, getRequestEvent } from '@solidjs/web';`,
    `import manifest from ${JSON.stringify(MANIFEST_ID)};`,
    `import Document from ${JSON.stringify(DOCUMENT_ID)};`,
    `import App from ${JSON.stringify(app)};`,
    ...errorBoundaryImport,
    ``,
    `export function render(request, context) {`,
    `  return renderToStream(() => (`,
    ...documentTree("App"),
    `  ), ${streamOptions});`,
    `}`,
  ].join("\n");
}

export function entryClientCode(clientMode: boolean, app: string): string {
  if (clientMode)
    return [
      `import { render } from '@solidjs/web';`,
      ...errorBoundaryImport,
      `import App from ${JSON.stringify(app)};`,
      ``,
      `render(() => <DefaultErrorBoundary><App /></DefaultErrorBoundary>, document.body);`,
    ].join("\n");
  return [
    `import { hydrate } from '@solidjs/web';`,
    ...errorBoundaryImport,
    `import Document from ${JSON.stringify(DOCUMENT_ID)};`,
    `import App from ${JSON.stringify(app)};`,
    ``,
    `hydrate(() => (`,
    ...documentTree("App"),
    `), document);`,
  ].join("\n");
}

export function documentShellCode(clientMode: boolean): string {
  return [
    ...(clientMode ? [] : [`import { HydrationScript } from '@solidjs/web';`, ``]),
    `export default function Document(props) {`,
    `  return (`,
    `    <html lang="en">`,
    `      <head>`,
    `        <meta charset="utf-8" />`,
    `        <meta name="viewport" content="width=device-width, initial-scale=1.0" />`,
    ...(clientMode ? [] : [`        <HydrationScript />`]),
    `      </head>`,
    `      <body>{props.children}</body>`,
    `    </html>`,
    `  );`,
    `}`,
  ].join("\n");
}

export const errorBoundaryCode = [
  `import { Errored } from 'solid-js';`,
  `import { httpStatus, isServer } from '@solidjs/web';`,
  ``,
  `function ErrorFallback(props) {`,
  `  console.error(props.error());`,
  `  httpStatus(500);`,
  `  return (`,
  `    <span style="font-size:1.5em;text-align:center;position:fixed;left:0;bottom:55%;width:100%">`,
  `      {isServer ? '500 | Internal Server Error' : 'Error | Uncaught Client Exception'}`,
  `    </span>`,
  `  );`,
  `}`,
  ``,
  `export function DefaultErrorBoundary(props) {`,
  `  return (`,
  `    <Errored fallback={(error) => <ErrorFallback error={error} />}>`,
  `      {props.children}`,
  `    </Errored>`,
  `  );`,
  `}`,
].join("\n");

/** The handler entry with `start.serverSetup`: the setup module completes before the handler loads. */
export function serverSetupHandlerCode(serverSetup: string): string {
  return [
    `await import(${JSON.stringify(serverSetup)});`,
    `const handler = await import(${JSON.stringify(HANDLER_IMPL_ID)});`,
    `export const handleRequest = handler.handleRequest;`,
    `export default handler.default;`,
    ``,
  ].join("\n");
}

export function handlerModuleCode(clientMode: boolean, middleware: string | undefined): string {
  const lines = [
    `import { createRequestEvent, createSSRResponse, commitEventResponse, isResponseEnvelope, reportRequestFailure } from '@solidjs/web';`,
    `import { provideRequestEvent } from ${JSON.stringify(STORAGE_SOURCE)};`,
    `import * as entry from ${JSON.stringify(ENTRY_SERVER_ID)};`,
    ...(middleware === undefined
      ? []
      : [`import middlewareModule from ${JSON.stringify(middleware)};`]),
    `import { handleServerFunctionRequest, endpoint } from ${JSON.stringify(SERVER_FUNCTION_HANDLER_ID)};`,
  ];
  lines.push(`import manifest from ${JSON.stringify(MANIFEST_ID)};`);
  lines.push(
    ``,
    `function joinAssetPath(base, file) {`,
    `  if (typeof base !== 'string' || !base) base = '/';`,
    `  if (base[base.length - 1] !== '/') base += '/';`,
    `  return base + (file[0] === '/' ? file.slice(1) : file);`,
    `}`,
    ``,
    `let clientEntryUrl;`,
    `function resolveClientEntry() {`,
    `  if (clientEntryUrl !== undefined) return clientEntryUrl;`,
    `  clientEntryUrl = null;`,
    `  const stamped = manifest._entry && manifest[manifest._entry];`,
    `  if (stamped && stamped.file) {`,
    `    return (clientEntryUrl = joinAssetPath(manifest._base, stamped.file));`,
    `  }`,
    `  for (const key in manifest) {`,
    `    const chunk = manifest[key];`,
    `    if (chunk && chunk.isEntry && chunk.file) {`,
    `      clientEntryUrl = joinAssetPath(manifest._base, chunk.file);`,
    `      break;`,
    `    }`,
    `  }`,
    `  return clientEntryUrl;`,
    `}`,
  );
  lines.push(``);
  if (middleware !== undefined)
    lines.push(
      `const middlewares = Array.isArray(middlewareModule) ? middlewareModule : [middlewareModule];`,
      `for (const mw of middlewares) {`,
      `  if (typeof mw !== 'function') {`,
      `    throw new Error('[@solidjs/vite-plugin] start.middleware must default-export a function or an array of functions: ' + ${JSON.stringify(middleware)});`,
      `  }`,
      `}`,
      `function runMiddleware(event, last) {`,
      `  let index = -1;`,
      `  function dispatch(i) {`,
      `    if (i <= index) return Promise.reject(new Error('[@solidjs/vite-plugin] next() called multiple times in start.middleware'));`,
      `    index = i;`,
      `    if (i === middlewares.length) return Promise.resolve(last());`,
      `    return Promise.resolve(middlewares[i](event, function next() {`,
      `      if (arguments.length && arguments[0] !== undefined) {`,
      `        return Promise.reject(new TypeError('[@solidjs/vite-plugin] start.middleware: next() takes no arguments. ' +`,
      `          'Middleware receives the request event — (event, next) — so to substitute the request, assign ' +`,
      `          'event.request = newRequest before calling next().'));`,
      `      }`,
      `      return dispatch(i + 1);`,
      `    }));`,
      `  }`,
      `  return dispatch(0);`,
      `}`,
    );
  else lines.push(`const runMiddleware = (event, next) => next();`);
  lines.push(
    ``,
    `function assertRenderMode(mode, source) {`,
    `  if (mode !== 'stream' && mode !== 'async') {`,
    `    throw new Error('[@solidjs/vite-plugin] ' + source + " must be 'stream' or 'async', got " + JSON.stringify(mode));`,
    `  }`,
    `  return mode;`,
    `}`,
  );
  lines.push(
    ``,
    `function assertNonce(nonce, source) {`,
    `  if (nonce == null || typeof nonce === 'string') return nonce || undefined;`,
    `  const prototype = typeof nonce === 'object' ? Object.getPrototypeOf(nonce) : undefined;`,
    `  const destination = (value) => value === false || (typeof value === 'string' && value !== '');`,
    `  if (`,
    `    (prototype === Object.prototype || prototype === null) &&`,
    `    Object.keys(nonce).every((key) => key === 'script' || key === 'style') &&`,
    `    destination(nonce.script) &&`,
    `    destination(nonce.style)`,
    `  ) {`,
    `    return nonce;`,
    `  }`,
    `  const got = Array.isArray(nonce) ? 'an array' : prototype ? 'an object with keys ' + JSON.stringify(Object.keys(nonce)) : typeof nonce;`,
    `  throw new Error('[@solidjs/vite-plugin] ' + source + ' must be a string, a { script, style } object (each a non-empty string or false), or undefined; got ' + got);`,
    `}`,
    ``,
    `function assertHostOptions(options) {`,
    `  if (options.renderMode !== undefined) assertRenderMode(options.renderMode, 'handleRequest options.renderMode');`,
    `  assertNonce(options.nonce, 'handleRequest options.nonce');`,
    `}`,
  );
  lines.push(
    ``,
    `function escapeAttribute(value) {`,
    `  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');`,
    `}`,
    ``,
    `function nonceAttribute(value) {`,
    `  return value ? ' nonce="' + escapeAttribute(value) + '"' : '';`,
    `}`,
    ``,
    `function destinationNonce(nonce, destination) {`,
    `  const value = typeof nonce === 'string' ? nonce : nonce && nonce[destination];`,
    `  return typeof value === 'string' && value ? value : undefined;`,
    `}`,
    ``,
    `function createHtmlChunkTransform(clientEntry, extraHead, nonce) {`,
    `  const nonceAttr = nonceAttribute(destinationNonce(nonce, 'script'));`,
    `  const styleAttr = nonceAttribute(destinationNonce(nonce, 'style'));`,
    `  let first = true;`,
    `  let injected = false;`,
    `  return (chunk) => {`,
  );
  lines.push(`    if (!injected && chunk.includes('</head>')) {`, `      injected = true;`);
  if (clientMode)
    lines.push(
      `      chunk = chunk.replace(/<script(?:\\s[^>]*)?>window\\._\\$HY\\|\\|[\\s\\S]*?<\\/script>(?:<!--xs-->)?/, '');`,
    );
  const headParts = [
    `(styleAttr ? '<meta property="csp-nonce"' + styleAttr + '>' : '')`,
    `(clientEntry ? '<script type="module"' + nonceAttr + ' src="' + clientEntry + '"${clientMode ? "" : " async"}></' + 'script>' : '')`,
  ];
  lines.push(`      chunk = chunk.replace('</head>', ${headParts.join(" + ")} + '</head>');`);
  lines.push(`    }`);
  if (clientMode)
    lines.push(
      `    if (chunk.includes('_$HY.s[')) {`,
      `      chunk = chunk.replace(/<script(?:\\s[^>]*)?>_\\$HY\\.s\\[[\\s\\S]*?<\\/script>/, '');`,
      `    }`,
    );
  lines.push(
    `    if (first) { first = false; chunk = '<!DOCTYPE html>' + chunk; }`,
    `    return chunk;`,
    `  };`,
    `}`,
  );
  lines.push(
    ``,
    `async function dispatchRequest(event, options, consumed) {`,
    `  const request = event.request;`,
  );
  lines.push(
    `  const requestPath = new URL(request.url).pathname;`,
    `  if (requestPath === endpoint || requestPath.startsWith(endpoint + '/')) {`,
    `    return handleServerFunctionRequest(request, {`,
    `      createEvent: () => event,`,
    `      ...options.serverFunctions,`,
    `    });`,
    `  }`,
  );
  lines.push(
    `  const clientEntry = options.clientEntry || resolveClientEntry();`,
    `  if (options.renderMode !== undefined) event.renderMode = options.renderMode;`,
    `  if (options.nonce !== undefined) event.nonce = options.nonce;`,
    `  const renderMode = event.renderMode === undefined || event.renderMode === null ? "stream" : assertRenderMode(event.renderMode, 'event.renderMode');`,
    ...(clientMode
      ? [
          `  if (assertNonce(event.nonce, 'event.nonce') !== undefined) {`,
          `    console.warn('[@solidjs/vite-plugin] event.nonce is ignored for the client-mode shell: it is ' +`,
          `      'prerendered once into dist/client/index.html, so a per-request nonce cannot reach it. Allow ' +`,
          `      "the shell's inline scripts by hash ('sha256-...') instead, or set ssr: true.");`,
          `    event.nonce = undefined;`,
          `  }`,
          `  const nonce = undefined;`,
        ]
      : [`  const nonce = assertNonce(event.nonce, 'event.nonce');`]),
    `  consumed.rendered = true;`,
    `  consumed.nonce = event.nonce;`,
    `  consumed.renderMode = event.renderMode;`,
    `  const renderContext = { clientEntry, ...options.context };`,
    `  if (nonce !== undefined) renderContext.nonce = nonce;`,
    `  let result = entry.render(request, renderContext);`,
    `  if (result && typeof result.pipe !== 'function' && typeof result.then === 'function') {`,
    `    result = await result;`,
    `  }`,
    `  if (renderMode === 'async' && result && typeof result.then === 'function') {`,
    `    result = await result;`,
    `  }`,
    `  if (result instanceof Response) return result;`,
    `  return createSSRResponse(result, event, {`,
    `    responseInit: options.responseInit,`,
    `    nonce: destinationNonce(nonce, 'script') || null,`,
    `    transformChunk: createHtmlChunkTransform(clientEntry, options.devHead, nonce),`,
    `  });`,
    `}`,
    ``,
  );
  lines.push(
    `function containFailure(error, event) {`,
    `  try {`,
    `    const thrown = isResponseEnvelope(error) ? error.response : error;`,
    `    if (thrown instanceof Response && thrown.status !== 0) return thrown;`,
    `  } catch {}`,
    `  reportRequestFailure(error, event);`,
    `  return new Response(null, { status: 500 });`,
    `}`,
    ``,
  );
  lines.push(
    `export async function handleRequest(request, options = {}) {`,
    `  assertHostOptions(options);`,
    `  const event = createRequestEvent(request, options.event);`,
    `  if (options.nonce !== undefined) event.nonce = options.nonce;`,
    `  if (options.renderMode !== undefined) event.renderMode = options.renderMode;`,
    `  const consumed = { rendered: false };`,
    `  const response = await provideRequestEvent(event, async () => {`,
    `    try {`,
    `      return await runMiddleware(event, () => dispatchRequest(event, options, consumed));`,
    `    } catch (error) {`,
    `      return containFailure(error, event);`,
    `    }`,
    `  });`,
    `  return commitEventResponse(response, event);`,
    `}`,
    ``,
    `export default {`,
    `  fetch(request) {`,
    `    return handleRequest(request);`,
    `  },`,
    `};`,
  );
  return lines.join("\n");
}

/**
 * The client's server-functions runtime, stamping every non-GET call with the build id. Its fetch
 * sends a read (a GET, or a POST Solid marks `read` for a long URL) that got no answer again, as
 * Karst's client transport does: after a network `TypeError`, or after 15 s unanswered (the try is
 * aborted), it waits 0.5 s, 1.5 s, then 3 s. Any response is an answer. An answered try's signal
 * keeps following the caller's, which Solid creates per call or per live wire: aborting it is how
 * Solid closes a live wire or a streamed result. A write is sent once with no deadline: an unknown
 * outcome may have run. A read whose last try got no answer, and a write whose request failed
 * (`TypeError`), reject with KST_SERVER_OPERATION_OUTCOME_UNKNOWN holding that failure as its
 * `cause`, the code Karst's client transport gives them, so the catalog words them as a server that
 * did not answer. A caller's abort rejects with its reason. An app's own `fetch` is wrapped the same
 * way.
 */
export function clientRuntimeCode(specifier: string, buildId: string): string {
  const source = JSON.stringify(specifier);
  return [
    `import { configureServerFunctionsClient as configure } from ${source};`,
    `export * from ${source};`,
    `const stamp = (hook) => (init, context) => {`,
    `  if (init.method != 'GET') init.headers[${JSON.stringify(BUILD_HEADER)}] = ${JSON.stringify(buildId)};`,
    `  return hook ? hook(init, context) : init;`,
    `};`,
    `const pause = (ms, signal) => new Promise((resolve, reject) => {`,
    `  const stop = () => { clearTimeout(timer); reject(signal.reason); };`,
    `  const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);`,
    `  signal?.addEventListener('abort', stop, { once: true });`,
    `});`,
    `const lost = (cause) => Object.assign(new Error('KST_SERVER_OPERATION_OUTCOME_UNKNOWN: the server did not answer', { cause }), { code: 'KST_SERVER_OPERATION_OUTCOME_UNKNOWN', fault: 'system' });`,
    `const reads = (send) => async (url, init) => {`,
    `  if (init.method != 'GET' && !init.read) return send(url, init).catch((error) => { throw error instanceof TypeError ? lost(error) : error; });`,
    `  const caller = init.signal;`,
    `  for (const wait of [500, 1500, 3000, -1]) {`,
    `    const attempt = new AbortController();`,
    `    const stop = () => attempt.abort(caller.reason);`,
    `    const timer = setTimeout(() => attempt.abort(new DOMException('the read got no answer in time', 'TimeoutError')), 15000);`,
    `    if (caller?.aborted) stop(); else caller?.addEventListener('abort', stop, { once: true });`,
    `    try {`,
    `      return await send(url, { ...init, signal: attempt.signal });`,
    `    } catch (error) {`,
    `      caller?.removeEventListener('abort', stop);`,
    `      if (caller?.aborted) throw caller.reason;`,
    `      if (!(error instanceof TypeError || attempt.signal.aborted)) throw error;`,
    `      if (wait < 0) throw lost(error);`,
    `    } finally {`,
    `      clearTimeout(timer);`,
    `    }`,
    `    await pause(wait, caller);`,
    `  }`,
    `};`,
    `configure({ prepareRequest: stamp(), fetch: reads((url, init) => fetch(url, init)) });`,
    `export function configureServerFunctionsClient(config) {`,
    `  configure(config && {`,
    `    ...config,`,
    `    ...(config.prepareRequest && { prepareRequest: stamp(config.prepareRequest) }),`,
    `    ...(config.fetch && { fetch: reads(config.fetch) }),`,
    `  });`,
    `}`,
  ].join("\n");
}

/** The server-function handler: the deployment secret, the setup module, every function module, the build id. */
export function serverFunctionHandlerCode(
  secret: string,
  serverSetup: string | undefined,
  buildId: string,
): string {
  return [
    `globalThis.__SOLID_SECRET__ ??= ${JSON.stringify(secret)};`,
    ...(serverSetup === undefined ? [] : [`import ${JSON.stringify(serverSetup)};`]),
    `import ${JSON.stringify(SERVER_FUNCTION_MANIFEST_ID)};`,
    `import { handleServerFunctionRequest as handle, configureServerFunctionsServer } from ${JSON.stringify(RUNTIME)};`,
    `import { provideRequestEvent } from ${JSON.stringify(STORAGE_SOURCE)};`,
    `configureServerFunctionsServer({ provideEvent: provideRequestEvent, endpoint: ${JSON.stringify(ENDPOINT)}, buildId: ${JSON.stringify(buildId)} });`,
    `export const endpoint = ${JSON.stringify(ENDPOINT)};`,
    `export function handleServerFunctionRequest(request, options) {`,
    `  const { event: eventInit, ...rest } = options || {};`,
    `  return handle(request, {`,
    `    provideEvent: provideRequestEvent,`,
    `    ...(eventInit ? { createEvent: (req) => ({ request: req, locals: {}, ...eventInit }) } : {}),`,
    `    ...rest,`,
    `  });`,
    `}`,
  ].join("\n");
}
