/**
 * Typed-invocation authoring source corpus.
 *
 * These are authored-source contracts, not parser implementation fixtures.
 */

const operation = [
  "async function renameTodo(id: string, title: string): Promise<string> {",
  '  "use server";',
  "  return title;",
  "}",
] as const;

const componentWithBinding = (
  tag: "Input" | "Button",
  event: "onCommit" | "onInput" | "onTap",
  handler: string,
): string =>
  [
    ...operation,
    "export function TodoRow(props: { todo: { id: string; title: string } }) {",
    "  const rename = action(renameTodo);",
    tag === "Input"
      ? `  return <Input value={props.todo.title} ${event}={${handler}} />;`
      : `  return <Button ${event}={${handler}}>Rename</Button>;`,
    "}",
    "",
  ].join("\n");

const componentWithRead = (read: string): string =>
  [
    ...operation,
    "export function TodoRow(props: { todo: { id: string; title: string } }) {",
    "  const rename = action(renameTodo);",
    `  const observed = createMemo(() => ${read});`,
    "  return <Text>{observed()}</Text>;",
    "}",
    "",
  ].join("\n");

const componentWithSubmission = (): string =>
  [
    ...operation,
    "export function TodoRow(props: { todo: { id: string; title: string } }) {",
    "  const rename = action(renameTodo);",
    "  const observed = submission(rename);",
    "  return <Text>{observed().status}</Text>;",
    "}",
    "",
  ].join("\n");

const invocationIdentityComponent = (
  declarations: readonly string[],
  returnedElement: string,
): string =>
  [
    ...operation,
    "export function Editor(props: { id: string }) {",
    "  const rename = action(renameTodo);",
    ...declarations.map((declaration) => `  ${declaration}`),
    `  return ${returnedElement};`,
    "}",
    "",
  ].join("\n");

export const INVOCATION_HANDLER_IDENTITY_SOURCE_CORPUS = [
  {
    id: "named-function",
    source: invocationIdentityComponent(
      [
        'function save() { rename(props.id, "a"); }',
        'function saveShut() { rename(props.id, "b"); }',
      ],
      "<Button onTap={save}>Save</Button>",
    ),
    expectedKinds: ["FuncDecl", "FuncDecl"],
    expectedIdentities: ["Editor#rename@save", "Editor#rename@saveShut"],
  },
  {
    id: "arrow-const",
    source: invocationIdentityComponent(
      [
        'const save = () => { rename(props.id, "a"); };',
        'const saveShut = () => { rename(props.id, "b"); };',
      ],
      "<Button onTap={save}>Save</Button>",
    ),
    expectedKinds: ["FuncDecl", "FuncDecl"],
    expectedIdentities: ["Editor#rename@save", "Editor#rename@saveShut"],
  },
  {
    id: "inline-jsx-arrow",
    source: invocationIdentityComponent(
      [],
      [
        "(",
        "    <Stack>",
        '      <Button id="save" onTap={() => rename(props.id, "a")}>Save</Button>',
        '      <Button id="save-shut" onTap={() => rename(props.id, "b")}>Save and close</Button>',
        "    </Stack>",
        "  )",
      ].join("\n"),
    ),
    expectedKinds: ["Arrow", "Arrow"],
    expectedIdentities: [
      "Editor#rename@jsx:0.onTap",
      "Editor#rename@jsx:1.onTap",
    ],
  },
  {
    id: "idless-inline-jsx-arrows",
    source: invocationIdentityComponent(
      [],
      [
        "(",
        "    <Stack>",
        '      <Button onTap={() => rename(props.id, "a")}>Save</Button>',
        '      <Button onTap={() => rename(props.id, "b")}>Save and close</Button>',
        "    </Stack>",
        "  )",
      ].join("\n"),
    ),
    expectedKinds: ["Arrow", "Arrow"],
    expectedIdentities: [
      "Editor#rename@jsx:0.onTap",
      "Editor#rename@jsx:1.onTap",
    ],
  },
] as const;

export const SAME_HANDLER_INVOCATION_SOURCE_CORPUS = [
  {
    id: "named-function",
    source: invocationIdentityComponent(
      ['function save() { rename(props.id, "a"); rename(props.id, "b"); }'],
      "<Button onTap={save}>Save</Button>",
    ),
    expectedKind: "FuncDecl",
    expectedIdentity: "Editor#rename@save",
  },
  {
    id: "arrow-const",
    source: invocationIdentityComponent(
      ['const save = () => { rename(props.id, "a"); rename(props.id, "b"); };'],
      "<Button onTap={save}>Save</Button>",
    ),
    expectedKind: "FuncDecl",
    expectedIdentity: "Editor#rename@save",
  },
  {
    id: "inline-jsx-arrow",
    source: invocationIdentityComponent(
      [],
      '<Button onTap={() => { rename(props.id, "a"); rename(props.id, "b"); }}>Save</Button>',
    ),
    expectedKind: "Arrow",
    expectedIdentity: "Editor#rename@jsx:root.onTap",
  },
] as const;

export const CANONICAL_ON_COMMIT_SOURCE = componentWithBinding(
  "Input",
  "onCommit",
  "(title: string) => rename(props.todo.id, title)",
);

export const ALPHA_EQUIVALENT_ON_COMMIT_SOURCE = componentWithBinding(
  "Input",
  "onCommit",
  "(value: string) => rename(props.todo.id, value)",
);

export const CANONICAL_ON_INPUT_SOURCE = componentWithBinding(
  "Input",
  "onInput",
  "(title: string) => rename(props.todo.id, title)",
);

/** Independently derived from the existing canonical printer rules. */
export const CANONICAL_ON_COMMIT_PRINT = [
  "async function renameTodo(id: string, title: string): Promise<string> {",
  '  "use server";',
  "  return title;",
  "}",
  "export function TodoRow(props: {",
  "    todo: {",
  "        id: string;",
  "        title: string;",
  "    };",
  "}) {",
  "  const rename = action(renameTodo);",
  "  return (",
  "    <Input onCommit={(title: string) => rename(props.todo.id, title)} value={props.todo.title} />",
  "  );",
  "}",
  "",
].join("\n");

export const POSITIVE_SOURCE_CORPUS = [
  {
    id: "input-on-commit-string",
    event: "Input.onCommit",
    source: CANONICAL_ON_COMMIT_SOURCE,
  },
  {
    id: "input-on-commit-string-alpha-equivalent",
    event: "Input.onCommit",
    source: ALPHA_EQUIVALENT_ON_COMMIT_SOURCE,
  },
  {
    id: "input-on-input-string",
    event: "Input.onInput",
    source: CANONICAL_ON_INPUT_SOURCE,
  },
  {
    id: "input-on-commit-string-block-body",
    event: "Input.onCommit",
    source: componentWithBinding(
      "Input",
      "onCommit",
      "(title: string) => { rename(props.todo.id, title); }",
    ),
  },
  {
    id: "payload-free-zero-param-compatible",
    event: "Button.onTap",
    source: componentWithBinding(
      "Button",
      "onTap",
      "() => rename(props.todo.id, props.todo.title)",
    ),
  },
  {
    id: "submission-latest-read",
    event: "read",
    source: componentWithSubmission(),
  },
] as const;

export const INVALID_BIND_ARROW_SOURCE_CORPUS = [
  {
    id: "two-parameters",
    handler: "(id: string, title: string) => rename(id, title)",
  },
  {
    id: "untyped-parameter",
    handler: "(title) => rename(props.todo.id, title)",
  },
  {
    id: "non-string-parameter",
    handler: "(title: number) => rename(props.todo.id, String(title))",
  },
  {
    id: "boolean-parameter",
    handler: "(title: boolean) => rename(props.todo.id, String(title))",
  },
  {
    id: "any-parameter",
    handler: "(title: any) => rename(props.todo.id, title)",
  },
  {
    id: "unknown-parameter",
    handler: "(title: unknown) => rename(props.todo.id, String(title))",
  },
  {
    id: "string-literal-parameter",
    handler: '(title: "fixed") => rename(props.todo.id, title)',
  },
  {
    id: "optional-parameter",
    handler: "(title?: string) => rename(props.todo.id, title)",
  },
  {
    id: "boxed-string-parameter",
    handler: "(title: String) => rename(props.todo.id, String(title))",
  },
  {
    id: "union-string-parameter",
    handler: '(title: string | "") => rename(props.todo.id, title)',
  },
  {
    id: "template-literal-string-ish-parameter",
    handler: "(title: `${string}`) => rename(props.todo.id, title)",
  },
  {
    id: "destructured-parameter",
    handler: "({ title }: { title: string }) => rename(props.todo.id, title)",
  },
  {
    id: "default-parameter",
    handler: '(title: string = "") => rename(props.todo.id, title)',
  },
  {
    id: "rest-parameter",
    handler: "(...title: string[]) => rename(props.todo.id, title[0])",
  },
  {
    id: "async-arrow",
    handler: "async (title: string) => rename(props.todo.id, title)",
  },
  {
    id: "generic-arrow",
    handler: "<T extends string>(title: T) => rename(props.todo.id, title)",
  },
] as const;

export const invalidBindArrowSource = (
  handler: (typeof INVALID_BIND_ARROW_SOURCE_CORPUS)[number]["handler"],
): string => componentWithBinding("Input", "onCommit", handler);

export const EVENT_COMPATIBILITY_SOURCE_CORPUS = [
  {
    id: "input-on-commit-string-compatible",
    source: CANONICAL_ON_COMMIT_SOURCE,
    handlerPayload: "string",
    eventPayload: "semantic-string",
    expected: "admit",
    expectedRepair: null,
  },
  {
    id: "input-on-input-string-compatible",
    source: CANONICAL_ON_INPUT_SOURCE,
    handlerPayload: "string",
    eventPayload: "semantic-string",
    expected: "admit",
    expectedRepair: null,
  },
  {
    id: "button-on-tap-payload-free-incompatible",
    source: componentWithBinding(
      "Button",
      "onTap",
      "(title: string) => rename(props.todo.id, title)",
    ),
    handlerPayload: "string",
    eventPayload: "native-activation",
    expected: "KST_ELEMENT_BINDING_INVALID",
    expectedRepair: "fix-element-binding",
  },
  {
    id: "input-on-commit-native-activation-incompatible",
    source: CANONICAL_ON_COMMIT_SOURCE,
    handlerPayload: "string",
    eventPayload: "native-activation",
    expected: "KST_ELEMENT_BINDING_INVALID",
    expectedRepair: "fix-element-binding",
  },
] as const;

/**
 * A named handler declaring the ONE parameter shape an event can supply.
 *
 * This used to be the refusal fixture for "a named handler is zero-parameter".
 * That rule was scaffolding and is gone: it made the two spellings of one
 * `FuncDecl` disagree, since an inline bind arrow has always admitted one exact
 * `string`. The named spelling now takes the same grammar, so this ADMITS —
 * `Input.onCommit`'s extractor is `current-string-value`, which supplies
 * exactly this.
 */
export const ONE_STRING_NAMED_HANDLER_SOURCE = [
  'import { createSignal } from "solid-js";',
  'const [draft, setDraft] = createSignal("");',
  "function rename(title: string) { setDraft(title); }",
  "const root = <Input value={draft()} onCommit={rename} />;",
  "",
].join("\n");

/**
 * The same handler with a parameter list no event can supply, declared in a
 * COMPONENT BODY — where the client tier is unambiguous, so the grammar is
 * decided at the declaration (KST_COMPONENT_DECLARATION_FORM_INVALID).
 *
 * Deliberately not the module-scope spelling. A top-level function's parameters
 * may be an imported capability binding rather than event-supplied, and graph
 * cannot tell those apart, so the module-scope verdict belongs to the
 * projector — which knows the event contract — not here.
 */
export const OVER_ARITY_NAMED_HANDLER_SOURCE = [
  'import { createSignal } from "solid-js";',
  "export function Row(props: {}) {",
  '  const [draft, setDraft] = createSignal("");',
  "  function rename(title: string, extra: string) { setDraft(title); }",
  "  return <Input value={draft()} onCommit={rename} />;",
  "}",
  "",
].join("\n");

/**
 * Exact `state()` is the complete authored member allow-set. Each row below is
 * source that must refuse with authored-operation diagnostic KST_SERVER_FUNCTION_INVALID; its
 * decoded-wire counterpart must refuse KST_MALFORMED_WIRE_INPUT.
 */
export const REJECTED_INVOCATION_MEMBER_SOURCE_CORPUS = [
  { id: "owner", source: componentWithRead("rename.owner") },
  { id: "occurrence-id", source: componentWithRead("rename.occurrenceId") },
  { id: "raw-ref", source: componentWithRead("rename.ref") },
  { id: "disposed", source: componentWithRead("rename.disposed") },
  { id: "bare-state-member", source: componentWithRead("rename.state") },
  { id: "state-with-argument", source: componentWithRead("rename.state(1)") },
  { id: "computed-state-member", source: componentWithRead('rename["state"]()') },
  {
    id: "run-member",
    source: componentWithRead('rename.run(props.todo.id, "title")'),
  },
  { id: "reset-member", source: componentWithRead("rename.reset()") },
  { id: "retry-member", source: componentWithRead("rename.retry()") },
  { id: "dispose-member", source: componentWithRead("rename.dispose()") },
  {
    id: "subscribe-member",
    source: componentWithRead("rename.subscribe(() => {})"),
  },
  {
    id: "on-state-change-member",
    source: componentWithRead("rename.onStateChange(() => {})"),
  },
  {
    id: "authored-state-write",
    source: componentWithRead('(rename.state().status = "idle")'),
  },
  { id: "constructor-reflection", source: componentWithRead("rename.constructor") },
  { id: "keys-reflection", source: componentWithRead("Object.keys(rename)") },
] as const;

export const ZERO_PARAMETER_COMPATIBILITY_SOURCE = componentWithBinding(
  "Input",
  "onCommit",
  '() => rename(props.todo.id, "fixed")',
);

export const ZERO_PARAMETER_COMPATIBILITY_PRINT = [
  "async function renameTodo(id: string, title: string): Promise<string> {",
  '  "use server";',
  "  return title;",
  "}",
  "export function TodoRow(props: {",
  "    todo: {",
  "        id: string;",
  "        title: string;",
  "    };",
  "}) {",
  "  const rename = action(renameTodo);",
  "  return (",
  '    <Input onCommit={() => rename(props.todo.id, "fixed")} value={props.todo.title} />',
  "  );",
  "}",
  "",
].join("\n");

/** Independently derived from the existing canonical printer rules. */
export const SUBMISSION_LATEST_READ_PRINT = [
  "async function renameTodo(id: string, title: string): Promise<string> {",
  '  "use server";',
  "  return title;",
  "}",
  "export function TodoRow(props: {",
  "    todo: {",
  "        id: string;",
  "        title: string;",
  "    };",
  "}) {",
  "  const rename = action(renameTodo);",
  "  const observed = submission(rename);",
  "  return (",
  "    <Text>",
  "      {observed().status}",
  "    </Text>",
  "  );",
  "}",
  "",
].join("\n");
