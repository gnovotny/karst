/**
 * Strada (TypeScript 6) LSP server for the installed verdict backend.
 *
 * A `runtime-script` speaking Content-Length framed JSON-RPC over stdio. It answers only the
 * surface `installed-checker-lsp-verdict.ts` uses: `initialize`, `initialized`,
 * `workspace/didChangeWatchedFiles`, `textDocument/diagnostic`, `$/cancelRequest`, `shutdown` and
 * `exit`. It sends responses only.
 *
 * Messages are handled strictly in arrival order, so a watched-file notification applies before the
 * next request. File contents and existence are read from the live filesystem; per-file versions
 * only tell the LanguageService which snapshots it may reuse.
 *
 * A program-wide error (tsconfig parse, options or global diagnostics) is never a clean verdict:
 * every diagnostic request fails while one is present.
 *
 * The compiler is the authority's: `--compiler-directory` names the TypeScript package directory
 * (`dirname(compilerPackageJsonFile)`), whose `lib/typescript.js` is loaded and whose `lib/` holds
 * the standard library. This file imports only `node:` builtins at runtime (the TypeScript import is
 * type-only and erased): it runs from source under Node type stripping and bundles as
 * `strada-lsp-server.js` with no externals.
 */
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type TypeScript from "@typescript/typescript6";

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const SERVER_NOT_INITIALIZED = -32002;
const REQUEST_CANCELLED = -32800;

const FILE_CREATED = 1;
const FILE_CHANGED = 2;
const FILE_DELETED = 3;

type RequestId = number | string;

interface Message {
  readonly jsonrpc?: unknown;
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: unknown;
}

class RequestError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

function compilerDirectoryArgument(argv: readonly string[]): string {
  const index = argv.indexOf("--compiler-directory");
  const value = index < 0 ? undefined : argv[index + 1];
  if (value === undefined || value === "" || resolve(value) !== value) {
    process.stderr.write(
      "strada-lsp-server: --compiler-directory <absolute directory> is required\n",
    );
    process.exit(2);
  }
  return value;
}

const compilerDirectory = compilerDirectoryArgument(process.argv.slice(2));
const ts = createRequire(join(compilerDirectory, "package.json"))(
  "./lib/typescript.js",
) as typeof TypeScript;
const libDirectory = join(compilerDirectory, "lib");

function send(message: object): void {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message });
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
}

function formatDiagnostic(diagnostic: TypeScript.Diagnostic): string {
  const text = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
  const location = diagnostic.file === undefined ? "" : `${diagnostic.file.fileName}: `;
  return `${location}TS${diagnostic.code}: ${text}`;
}

/** LSP line starts: `\n`, `\r\n` and `\r` end a line; U+2028 and U+2029 do not. */
function lspLineStarts(text: string): number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 13) {
      if (text.charCodeAt(index + 1) === 10) index += 1;
      starts.push(index + 1);
    } else if (code === 10) {
      starts.push(index + 1);
    }
  }
  return starts;
}

function lspPosition(
  starts: readonly number[],
  offset: number,
): { line: number; character: number } {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle]! <= offset) low = middle;
    else high = middle - 1;
  }
  return { line: low, character: offset - starts[low]! };
}

interface Project {
  /** Applies one watched-file event; created, deleted and config events re-read the roster. */
  touch(path: string, type: number): void;
  diagnostics(path: string): object[];
}

function createProject(root: string): Project {
  const configFile = join(root, "tsconfig.json");
  const versions = new Map<string, number>();
  let projectVersion = 0;
  let options: TypeScript.CompilerOptions = {};
  let roots: string[] = [];
  let configErrors: readonly TypeScript.Diagnostic[] = [];
  let checkedProjectVersion = -1;
  let programErrors: readonly string[] = [];

  const reload = (): void => {
    const read = ts.readConfigFile(configFile, ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(
      read.config ?? {},
      ts.sys,
      root,
      undefined,
      configFile,
    );
    configErrors = read.error === undefined ? parsed.errors : [read.error, ...parsed.errors];
    options = parsed.options;
    roots = parsed.fileNames.map((fileName) => resolve(fileName));
    projectVersion += 1;
  };

  const host: TypeScript.LanguageServiceHost = {
    getCompilationSettings: () => options,
    getProjectVersion: () => String(projectVersion),
    getScriptFileNames: () => roots,
    getScriptVersion: (fileName) => String(versions.get(resolve(fileName)) ?? 0),
    getScriptSnapshot: (fileName) => {
      const text = ts.sys.readFile(fileName);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => root,
    // The program resolves every `lib` entry and lib reference in the directory of this file.
    getDefaultLibFileName: (compilerOptions) =>
      join(libDirectory, ts.getDefaultLibFileName(compilerOptions)),
    fileExists: (path) => ts.sys.fileExists(path),
    readFile: (path, encoding) => ts.sys.readFile(path, encoding),
    readDirectory: (path, extensions, exclude, include, depth) =>
      ts.sys.readDirectory(path, extensions, exclude, include, depth),
    directoryExists: (path) => ts.sys.directoryExists(path),
    getDirectories: (path) => ts.sys.getDirectories(path),
    realpath: (path) => ts.sys.realpath?.(path) ?? path,
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
  };
  const service = ts.createLanguageService(host, ts.createDocumentRegistry());
  reload();

  const assertNoProgramErrors = (): void => {
    if (checkedProjectVersion !== projectVersion) {
      const program = service.getProgram();
      if (program === undefined)
        throw new RequestError(INTERNAL_ERROR, "TypeScript program is unavailable");
      // A lib reached only through another lib's `/// <reference lib>` reports its absence on the
      // referencing lib, whose diagnostics skipLibCheck suppresses. Require every reference here.
      const files = program.getSourceFiles();
      const present = new Set(files.map((file) => file.fileName));
      const missingLibraries = files
        .filter((file) => program.isSourceFileDefaultLibrary(file))
        .flatMap((file) =>
          file.libReferenceDirectives.flatMap((reference) => {
            const library = join(libDirectory, `lib.${reference.fileName.toLowerCase()}.d.ts`);
            return present.has(library)
              ? []
              : [`${library} referenced by ${file.fileName} is not in the program`];
          }),
        );
      programErrors = [
        ...[...configErrors, ...service.getCompilerOptionsDiagnostics()].map(formatDiagnostic),
        ...missingLibraries,
      ];
      checkedProjectVersion = projectVersion;
    }
    if (programErrors.length > 0) {
      throw new RequestError(
        INTERNAL_ERROR,
        `program-wide TypeScript errors: ${programErrors.join("; ")}`,
      );
    }
  };

  return {
    touch(path, type) {
      versions.set(path, (versions.get(path) ?? 0) + 1);
      projectVersion += 1;
      if (type !== FILE_CHANGED || path === configFile) reload();
    },
    diagnostics(path) {
      assertNoProgramErrors();
      const source = service.getProgram()?.getSourceFile(path);
      if (source === undefined) {
        throw new RequestError(INVALID_PARAMS, `${path} is not part of the TypeScript program`);
      }
      const starts = lspLineStarts(source.text);
      return [
        ...service.getSyntacticDiagnostics(path),
        ...service.getSemanticDiagnostics(path),
      ].map((diagnostic) => {
        let severity: 1 | 2;
        if (diagnostic.category === ts.DiagnosticCategory.Error) severity = 1;
        else if (diagnostic.category === ts.DiagnosticCategory.Warning) severity = 2;
        else
          throw new RequestError(
            INTERNAL_ERROR,
            `unexpected diagnostic category: ${formatDiagnostic(diagnostic)}`,
          );
        if (diagnostic.start === undefined || diagnostic.file?.fileName !== source.fileName) {
          throw new RequestError(
            INTERNAL_ERROR,
            `diagnostic has no position in ${path}: ${formatDiagnostic(diagnostic)}`,
          );
        }
        return {
          range: {
            start: lspPosition(starts, diagnostic.start),
            end: lspPosition(starts, diagnostic.start + (diagnostic.length ?? 0)),
          },
          severity,
          code: diagnostic.code,
          source: "ts",
          message: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
        };
      });
    },
  };
}

function uriPath(uri: unknown): string {
  if (typeof uri !== "string" || !uri.startsWith("file:")) {
    throw new RequestError(INVALID_PARAMS, "expected a file URI");
  }
  return resolve(fileURLToPath(uri));
}

let project: Project | undefined;
let shuttingDown = false;
const cancelled = new Set<RequestId>();

function request(method: string, params: unknown): unknown {
  if (method === "initialize") {
    if (project !== undefined) throw new RequestError(INVALID_REQUEST, "already initialized");
    const rootUri = (params as { readonly rootUri?: unknown } | undefined)?.rootUri;
    project = createProject(uriPath(rootUri));
    return {
      capabilities: {
        diagnosticProvider: { interFileDependencies: true, workspaceDiagnostics: false },
      },
      serverInfo: { name: "typescript", version: ts.version },
    };
  }
  if (method === "shutdown") {
    shuttingDown = true;
    return null;
  }
  if (project === undefined)
    throw new RequestError(SERVER_NOT_INITIALIZED, "server is not initialized");
  if (shuttingDown) throw new RequestError(INVALID_REQUEST, "server is shutting down");
  if (method === "textDocument/diagnostic") {
    const uri = (params as { readonly textDocument?: { readonly uri?: unknown } } | undefined)
      ?.textDocument?.uri;
    return { kind: "full", items: project.diagnostics(uriPath(uri)) };
  }
  throw new RequestError(METHOD_NOT_FOUND, `unsupported request ${method}`);
}

function notification(method: string, params: unknown): void {
  if (method === "exit") process.exit(0);
  if (method === "workspace/didChangeWatchedFiles" && project !== undefined) {
    const changes = (params as { readonly changes?: unknown } | undefined)?.changes;
    if (!Array.isArray(changes)) return;
    for (const change of changes as readonly {
      readonly uri?: unknown;
      readonly type?: unknown;
    }[]) {
      if (
        change.type !== FILE_CREATED &&
        change.type !== FILE_CHANGED &&
        change.type !== FILE_DELETED
      )
        continue;
      project.touch(uriPath(change.uri), change.type);
    }
  }
  // `initialized`, `$/cancelRequest` (recorded on arrival) and unknown notifications need no work.
}

function handle(message: Message): void {
  const hasId = typeof message.id === "number" || typeof message.id === "string";
  if (typeof message.method !== "string") {
    // Responses to server requests never occur: this server sends none.
    return;
  }
  if (!hasId) {
    try {
      notification(message.method, message.params);
    } catch (error) {
      // A notification has no reply; a malformed one leaves the project state uncertain.
      process.stderr.write(`strada-lsp-server: ${message.method} failed: ${String(error)}\n`);
      process.exit(1);
    }
    return;
  }
  const id = message.id as RequestId;
  if (cancelled.delete(id)) {
    send({ id, error: { code: REQUEST_CANCELLED, message: "request cancelled" } });
    return;
  }
  try {
    send({ id, result: request(message.method, message.params) });
  } catch (error) {
    send({
      id,
      error: {
        code: error instanceof RequestError ? error.code : INTERNAL_ERROR,
        message: error instanceof Error ? error.message : String(error),
      },
    });
  }
}

let buffer = Buffer.alloc(0);

function readMessages(): Message[] {
  const messages: Message[] = [];
  for (;;) {
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd < 0) return messages;
    const header = buffer.subarray(0, headerEnd).toString("ascii");
    const match = /(?:^|\r\n)Content-Length: (\d+)(?:\r\n|$)/iu.exec(header);
    if (match === null) throw new RequestError(PARSE_ERROR, "missing Content-Length");
    const length = Number(match[1]);
    const bodyStart = headerEnd + 4;
    if (buffer.length < bodyStart + length) return messages;
    const body = buffer.subarray(bodyStart, bodyStart + length).toString("utf8");
    buffer = buffer.subarray(bodyStart + length);
    messages.push(JSON.parse(body) as Message);
  }
}

process.stdin.on("data", (chunk: Buffer) => {
  buffer = Buffer.concat([buffer, chunk]);
  let messages: Message[];
  try {
    messages = readMessages();
  } catch (error) {
    process.stderr.write(`strada-lsp-server: protocol error: ${String(error)}\n`);
    process.exit(1);
  }
  // A cancellation already received applies to a queued request that has not started yet.
  for (const message of messages) {
    if (message.method === "$/cancelRequest") {
      const id = (message.params as { readonly id?: unknown } | undefined)?.id;
      if (typeof id === "number" || typeof id === "string") cancelled.add(id);
    }
  }
  for (const message of messages) handle(message);
  // A cancellation for a request that was already answered has nothing left to cancel.
  cancelled.clear();
});
process.stdin.on("end", () => process.exit(0));
