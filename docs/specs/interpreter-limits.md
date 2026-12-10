# Interpreter limits

## Scope

What code that runs under ESM cannot do under the interpreter, for a builder choosing an executor or
changing qualification. [Execution](execution.md) owns profiles, crossings, metering and async
continuations. [Dialect](dialect.md) owns what every executor refuses: `var`, `delete`, BigInt
literals, top-level `await`, `#x in o` and computed class keys other than the iteration symbols, among others. Those are not listed here.

Sources: `nf-interpreter/src/record/qualification.ts` and `record/jsx-confidence.ts` (qualification),
`evaluator/interp.ts`, `evaluator/stdlib.ts`, `evaluator/relaxed-jsx-shape.ts`, `evaluator/freeze.ts` and
`evaluator/strict-data.ts` (evaluation), `nf-core/src/native-member-gaps.ts`, `relaxed-ambient-table.ts`,
`deterministic-stdlib.ts` and `fuel.ts`, `authoring/src/nf-partition.ts`.

Qualification refusals are KST_EXECUTION_PROFILE_UNSUPPORTED before activation. `uc` below is its reason `unsupported-construct`
with the named kind. Run-time refusals happen after the module qualified, and a KST_INTERPRETED_FORM_UNSUPPORTED limitation is
uncatchable, so `try` does not recover it.

## Limits

### Language forms: both profiles

| Form | Refusal |
|---|---|
| Async generators: declaration, expression, class or object method | uc `FuncDecl`, `FunctionExpr` |
| Tagged templates in a server function body | uc `TaggedTemplate` |
| Inline `"use server"`, server-projection core actions, Router query and action declarations outside the admitted forms | `unsupported-server-form` |
| Two Router queries over one imported server function binding in a client module (`query(load, "a")`, `query(load, "b")`); import it once per query under its own name | KST_SERVER_FUNCTION_SHARED_BY_QUERIES |
| Internal-cell module cycles between interpreted modules | `dependency-cycle` |
| The `arguments` object | relaxed `unknown-global`, strict `missing-binding` |

Module initialization is analysed before activation, and these refuse there or in a helper it calls:

| Form | Refusal |
|---|---|
| A chosen callee, `(c ? f : g)()`, or a call through a binding that a callable handed to the host may write | uc `ambiguous-initializer-call` |
| A recursive call, or a call to a helper that throws on every path | uc `recursive-initializer-call`, `throwing-initializer-call` |
| A loop whose joined state has not settled after 64 iterations | uc `ambiguous-initializer-loop` |
| `while (true)` with no `break` | uc `unbounded-initializer-loop` |
| A `break` or `continue` that only some paths take, out of a `switch` or a `for…of` over an array literal | uc `ambiguous-initializer-completion` |
| A cross-host call; reads are allowed | `unsupported-external-binding` |

A helper's early `return`, a `return` inside a loop and a guard that throws join the paths that
continue. A call on an authored array, record or class instance (`[1, 2].map(f)`, `seen.push(x)`,
`o.m()`) runs as a host call, as one on a host result does: the analysis does not follow the callback
or method it runs, so a server call inside one refuses KST_INTERPRETER_EVALUATION_INVALID at client activation, not here. A name
a destructuring pattern binds or assigns, at any depth or as a rest element, reads as the member read
of its source: `const { f } = o; f()` runs as `o.f()` does, and `const [s] = [g]; s()` as `[g][0]()`. A
default that may or may not run, in a pattern or a parameter, joins both paths' values and state, so
`const { f = g } = o; f()` refuses `ambiguous-initializer-call`. A
generator call runs no body code: the analysis hands the generator function and its arguments to the
host, and the generator object is untracked.

### Language forms: relaxed

`await` refuses as uc `await-position`, repair `hoist-await-into-const`, inside a `new` callee, an
assignment target (`(await o).x = 1`, `o[await k] = 1`), an update target, `switch` discriminants and
`case` tests, destructuring defaults, and JSX. Other positions, `new` arguments, optional chains and
the value of a member assignment included, `Promise.all`, `.then` chains, async arrows and class async
methods run ([Async continuations](execution.md#async-continuations)).

`for await` runs in an async function as natively, over a live async iterable (a host stream,
`res.body`) and over a live or authored sync iterable (an array of promises), each value awaited.
`break`, `return` and a throw await the iterator's `return`: a rejecting `return` propagates on `break`
and `return`, and a throw wins over it. A rejected value closes a sync iterator one reaction later than
natively; values and the call order match. An authored object with its own `Symbol.asyncIterator`, or
an own or inherited `Symbol.iterator`, refuses KST_INTERPRETED_FORM_UNSUPPORTED.

Sync generators run: declarations, expressions, and object and class methods. A call binds its
parameters (a default's throw throws from the call), runs no body code and returns a native generator
object (one prototype per generator function, `Symbol.toStringTag` `"Generator"`); `next`, `throw` and
`return` each resume the body as one host-to-interpreted entry, so a resumption after its invocation
drained or its run was superseded refuses as a late callback does (table below). `yield` and `yield*`
run only at statement level: `yield v;`, `const x = yield v;` (any target), `x = yield v;` to an
identifier and `return yield v;`, each also under type-only `as` or `!` (`(yield v) as T`). Any
other position refuses uc `yield-position`, repair `hoist-yield-into-const`. `yield*` steps an array
by index and any other iterable through its `Symbol.iterator`, forwarding `next`, `throw` and
`return` as natively, except that a non-done inner result passes out as a fresh object: its `done`
and `value` are read once each, where native reads `done` twice and passes the object itself. A
resumption enters on the frame of the run that calls it, else on the one its generator was created
on. Each nested `yield*` over an interpreted generator is one more nested host re-entry, so nesting
is bounded by the re-entry depth (KST_EVALUATION_DEPTH_EXCEEDED at 128). Reading a generator
function's `prototype` refuses.

`for…of`, spread and array destructuring iterate an interpreter-owned object (a record or class
instance) whose own or inherited `Symbol.iterator` is a function through the iteration protocol, as
natively: a generator method keyed `[Symbol.iterator]` in an object literal or a class, or one assigned to
`C.prototype[Symbol.iterator]`, is lazy, and `break` runs its `finally`.

Object-literal methods run, computed and async included: each is named from its key, binds the
receiver it is called on, and has no `prototype`. `super` in one and object-literal getters and
setters refuse KST_UNSUPPORTED_SOURCE_FORM at normalization on every executor ([Dialect](dialect.md)).

A relaxed `import("./m")` of a module of the same partition evaluates to a native Promise of that
module's namespace, one per module per instance: a Proxy whose descriptors are a native namespace's
(writable, non-configurable exports and `default` in code-unit order, `Symbol.toStringTag`
`"Module"`, writes refused), reading each export's cell on access, so an in-place update of the
module shows through a namespace taken before it. Every module initializes during activation, so the
Promise fulfils after its module initialized.

`#private` fields, methods, accessors and static members run as natively. Each class evaluation has its
own private names, held per object outside its properties, so `Object.keys`, `JSON.stringify` and host
code see none; reading or writing one on an object without it, writing a private method, or reading an
accessor without a getter throws the native `TypeError`. A private field holds a method reference
detached from its receiver, as a property does. The update guard treats a private read or write as a
member read or write of its object keyed `#name`, a static member's object being its class, and a
field definition, public or private, as a write (a `super()` return override can define one on kept
state). A `[Symbol.iterator]` or
`[Symbol.asyncIterator]` method, accessor or field, the computed keys the [Dialect](dialect.md) admits,
evaluates its key once, at definition; a generator method so keyed runs as any sync generator
method does, and an async-generator one refuses.

| Form | Refusal |
|---|---|
| Assigning an ambient row, `new` on or calling an interpreter row | uc `ambient-assignment`, `ambient-constructor`, `uncallable-ambient` |
| Live-refresh or optimism wrapper not imported directly from `karst/reactive-data` | `unsupported-server-form` |
| JSX `children` attribute, `textContent` with children | uc `children-attribute`, `text-content-with-children` |
| JSX fragment as an intrinsic element's child | uc `fragment-intrinsic-child` |
| JSX `ref` outside the admitted kinds: `ref={c ? a : b}` | uc `ref-expression` |
| JSX memoized condition inside a branch; `&&` under `\|\|` or `??` | uc `jsx-condition-in-conditional-branch`, `jsx-and-condition-under-or` |
| JSX forms the Solid compiler folds and the evaluator does not: `{String(1)}`, `{Math.max(1, 2)}`, a constant `let` | uc `jsx-compiler-fold`, `jsx-let-confidence` |
| JSX source order, deopt, computed style order, empty class key | uc `jsx-source-order-confidence`, `jsx-compiler-deopt`, `jsx-style-computed-order`, `jsx-class-empty-key` |
| A component tag with no binding | `missing-binding` |
| `import()` other than a constant one of a relaxed partition module: a package or computed specifier, a target outside the partition, a strict target (`profile: "strict"`), or a target that declares a binding the other host owns (a `"use server"` function, or on the server projection a declaration only client code or `import()` reaches); use a static import | uc `DynamicImport`, `replacement: "use-static-import"` |
| A capability passed to a helper's array callback through a member result the analysis does not model: `h([Storage].slice(0))` with `function h(xs) { return xs.map((s) => s.grantUpload("x")); }`. `h([Storage])` publishes | KST_EXECUTION_PROFILE_UNSUPPORTED uc, from analysis KST_UNSUPPORTED_SOURCE_FORM |
| A module-level object holding a function literal or method beside a field other than a function literal, primitive literal, binding or such object, or with a spread or computed key: `const o = { m: () => 1, n: f() }`. `{ m: () => 1 }` and `{ m() { return this.n(); }, n: () => 1 }` publish. A record whose method reads `this`, handed to an imported function, publishes with it as `this`, as a local one does | KST_EXECUTION_PROFILE_UNSUPPORTED uc, from analysis KST_UNSUPPORTED_SOURCE_FORM |

### Language forms: strict

| Form | Refusal |
|---|---|
| All `await` and `for await`, async arrows and function expressions, async non-server functions. An exported async function in a `"use server"` module qualifies, and its body cannot `await` | uc `Await`, `ForOf`, `Arrow`, `FunctionExpr`, `FuncDecl` |
| Sync generators and `yield` | uc `FuncDecl`, `FunctionExpr`, `Yield` |
| `.then`, `.catch`, `.finally` | uc `promise-continuation` |
| `this` | uc `This` |
| Object-literal methods, computed and async included: `{ m() {} }` | uc `object-method` |
| Classes, `#private` members and iteration-symbol keys included | uc `ClassDecl`, `ClassField`, `ClassMethod`, `ClassConstructor`, `Super`, `PrivateMember`, `ClassComputedField`, `ClassComputedMethod` |
| Bodiless function and method overload signatures, repair `directive: "use relaxed"` | uc `FuncOverload`, `ClassMethodOverload` |
| Enums | uc `EnumDecl`, `EnumMember` |
| A `type` or `interface` below its module; `declare global` | uc `TypeAliasDecl`, `InterfaceDecl`, `GlobalAugmentation`, `AmbientVar` |
| Generic declarations, `as`, non-null `!` | uc `TypeParams`, `TypeParam`, `AsExpr`, `NonNull` |
| JSX and components | uc `ComponentDecl`, `Fragment`, `SpreadAttr`, `PropRead` |
| Writing to, or calling a mutating method on, a parameter of a top-level function | uc `frozen-input-mutation` |
| `import.meta.env` | uc `ImportMetaEnv` |
| Regex literals | uc `RegexLit` |
| `import()` | uc `DynamicImport` |
| Destructuring assignment `[a, b] = v`, `({ k } = v)` | uc `AssignArrayPattern`, `AssignObjectPattern`, `AssignPatternProp`, `AssignDefault`, `AssignRest` |

### Built-ins: relaxed

`Math`, `JSON`, `Number`, `Object`, `Array`, `String`, `Error`, `Date`, `Map` and `Set` are host rows, so
their members are native. Gaps apply to interpreter-owned receivers: strings, numbers, booleans, array and
object literals, spreads, rest bindings, and results of `split`, `map` or `filter` on an authored array.
Host results such as `Object.keys` or `JSON.parse` are live and keep native members, so one call can run or
refuse depending on where its receiver came from. Reading a gap refuses KST_INTERPRETED_FORM_UNSUPPORTED at run time, even under
`typeof`; a name in no list reads `undefined`.

| Receiver | Members that refuse |
|---|---|
| String | `isWellFormed`, `toWellFormed`, `substr`, `trimLeft`, `trimRight` and the 13 HTML wrappers. `Object("a").substr(1)` runs |
| Authored record | The 4 legacy accessors. Class instances are native |
| Closure, method reference, stdlib-shared callable | `toString`, `arguments`, `caller` |
| Number, boolean | `toExponential`, `valueOf`; `toString`, `valueOf` |

Relaxed code has these members on interpreter-owned receivers, on both hosts' tables, with native results; an
own key still wins. Reading one binds it to its receiver for interpreted calls; crossing to a host
or stored in an authored object or array, a member is the native function, detached as natively, so
`p.then(xs.push)` rejects with a TypeError. Effects analysis treats them as defined in a relaxed unit:
a callback or an object argument contributes its effects, and the receiver escapes when the member runs its elements' code:

- String `replace`, `replaceAll`, `match`, `matchAll`, `search`, `split`, `localeCompare`,
  `toLocaleLowerCase`, `toLocaleUpperCase`, `normalize`, run by the realm's `String.prototype`. A string
  pattern to `match`, `matchAll` or `search` compiles to a RegExp, as natively, and a RegExp separator
  splits by the RegExp. A
  pattern or a non-callable replacement that is an authored object or function, and a replace callback
  returning a function, refuse KST_INTERPRETED_FORM_UNSUPPORTED. `match` and `matchAll` results are live. String `toString` and
  `valueOf` return the string.
- Array `toSorted`, `toReversed`, `toSpliced`, `with`, `copyWithin`, `findLast`, `findLastIndex`, `reduceRight`,
  interpreter-owned and charged per element and comparison. `sort` charges the same on strict too. Array
  `toString` calls the array's `join`, an own one included, and converts elements as
  [object coercion](#semantic-differences) does. `toLocaleString` converts each element natively, with its own
  conversion methods. A native conversion charges each element of an authored array it walks, nested arrays
  and each path to a shared array included, and a function reached that way refuses KST_INTERPRETED_FORM_UNSUPPORTED, including a
  replace callback's result and a `localeCompare`, locale or property-key argument. A record's fields are not
  walked: it converts by its own conversion method or to `[object Object]`, as natively.
- Record `hasOwnProperty`, `isPrototypeOf`, `propertyIsEnumerable`, `toString`, `toLocaleString`, `valueOf`, run by
  the realm's `Object.prototype`, and array `hasOwnProperty`, `isPrototypeOf`, `propertyIsEnumerable`, `valueOf`. A computed read answers them too, so `counts[word]` with `word` `"toString"` reads
  the method, as natively.
- Array `keys`, `values`, `entries`, and string `matchAll`, return the realm's iterator, not an array of
  pairs; an array's `Symbol.iterator` reads as its `values`. It is live, so a value read from it stays
  live for the rest of its life, with native members and host-call prices: `[a].values()` changes what
  `a.map` costs.

`call`, `apply` and `bind` run on closures, method references (`[].push`, `({}).toString`) and
stdlib-shared callables (`Math.max`, `parseInt`). Effects analysis treats them on a method
reference as an opaque call, so their arguments escape and a callback's capability reaches the
envelope. On a method reference, `call` and `apply` run the native member it names on the receiver
they are given, charged as a direct call plus the `call` read:

- A string member other than `toString` and `valueOf` converts its receiver to a string as
  natively, then runs as on that string: `"".trim.call(obj)`.
- Any other member runs natively on a live receiver: `({}).hasOwnProperty.call(live, k)`.
- An interpreter-owned receiver whose own member is that one takes the direct call's arm:
  `[].push.call(xs, 1)`.
- Otherwise a record member runs on any receiver (`({}).toString.call([])` is `[object Array]`),
  and an array, number or function member runs as a host call, its receiver crossing as a host
  argument does (`[].slice.call({ length: 1, 0: "a" })`). That host work is unmetered.
- An interpreted function, a stdlib namespace or an interpreter-raised error as another member's
  receiver refuses KST_INTERPRETED_FORM_UNSUPPORTED.

`apply` takes an array or array-like list; an object `length` refuses KST_INTERPRETED_FORM_UNSUPPORTED. `bind` returns a
closure with the native `name` (`bound push`) and `length`, which crosses to a host as a callable.
`Array.of`, `Array.from` and the `Promise` statics refuse KST_INTERPRETED_FORM_UNSUPPORTED with an interpreted function as
their receiver, however `call`, `apply`, `bind` or `Reflect.apply` route it: natively they construct
it. `Reflect.construct` refuses KST_INTERPRETED_FORM_UNSUPPORTED with an interpreted function that is not a class as its
target or `newTarget`; an interpreted class constructs as natively.

Array callbacks receive the element, its index and the array, as natively. A fixed-arity stdlib
callback ignores arguments past its `length`; `Math.max`, `Math.min` and `Math.hypot` read every
argument and convert an array argument natively, as `[1, 2].map(Math.max)` does, and an object
argument refuses KST_INTERPRETED_FORM_UNSUPPORTED.

Publishing a relaxed server module admits a call of every row of its ambient table, `fetch`, `crypto`,
`console`, `parseInt` and `new TextEncoder()` included, in a function and at module initialization
(`RELAXED_SERVER_PLAIN_GLOBALS`, `authoring/src/publish.ts`). An authored callback or conversion method
passed to a row (`Uint8Array.from(xs, f)`, `JSON.stringify(v, f)`, `atob({ toString })`) contributes its
capability effects. With effects analysis on, a free call root outside the table refuses KST_AMBIENT_AUTHORITY_FORBIDDEN; off,
it refuses `unknown-global` (KST_EXECUTION_PROFILE_UNSUPPORTED). `"use esm"` admits these calls. With effects analysis on, an
element assignment to a typed array (`bytes[0] = 1`) refuses KST_EXECUTION_PROFILE_UNSUPPORTED `unsupported-construct` with
cause KST_UNSUPPORTED_SOURCE_FORM (a member write outside the analyzable slice); `bytes.set([1], 0)` publishes.

Ambient names outside a host's table refuse `unknown-global` in qualification (`relaxed-ambient-table.ts`).
The server table lacks `Proxy`, `FinalizationRegistry`, `AbortSignal`, the stream classes other than
`ReadableStream`, `performance`, `navigator`, `Buffer`, `Iterator`, `setTimeout`, `setInterval`,
`clearTimeout`, `clearInterval`, `queueMicrotask` and `globalThis.x`. The client table lacks
`Function`, `eval`, `Iterator`, `Buffer` and `process`. On the server, reading `process` beyond `env`
refuses KST_INTERPRETED_FORM_UNSUPPORTED.

On both tables, reading a `RegExp` legacy static refuses KST_INTERPRETED_FORM_UNSUPPORTED: `input`, `$_`, `lastMatch`, `$&`,
`lastParen`, `$+`, `leftContext`, `` $` ``, `rightContext`, `$'` and `$1` to `$9`. They hold the realm's
last match, so one invocation could read another's input. The refusal covers every read whose holder
chain reaches the realm's `RegExp`: a computed key, a subclass, `super` in its static method and
`Object.create(RegExp)`. `Reflect.get(RegExp, "input")`, and a getter taken out through
`Object.getOwnPropertyDescriptor` or `__lookupGetter__`, then called or defined on another object,
still read them (HRD-432).

### Built-ins: strict

Only `undefined`, `NaN`, `Infinity`, `Math`, `JSON`, `Number`, `String`, `Array`, `Object`, `Error`, `Date`,
`Set` and `Map` exist (`deterministic-stdlib.ts`). Any other global, `Promise`, `console`, `fetch` and
`parseInt` included, refuses `missing-binding` in qualification. These refuse at run time, KST_INTERPRETED_FORM_UNSUPPORTED unless
noted:

- Every name in `NATIVE_MEMBER_GAPS` for strings, arrays, records, numbers, booleans and functions, so also
  every member the relaxed list above adds, `substring`, `call`, `apply` and `bind`.
- An array passed to a scalar stdlib function that reads it: `[1, 2].map(Math.max)`,
  `[3, 4].map(Math.hypot)`.
- `Math` beyond `abs`, `ceil`, `floor`, `round`, `trunc`, `sign`, `sqrt`, `min`, `max`, `pow`, `exp`,
  `log`, `log2`, `log10`, `cbrt`, `hypot` and its constants. These are the host engine's functions,
  as `**` is the host's operator; no path needs server and client to compute the same number.
- `Object` beyond its 8 statics; `Array` beyond `isArray` and `of`; `String.raw`;
  `Error.captureStackTrace`.
- Calling `Number(x)`, `Object(x)`, `Array(x)`, `new Array(n)`, `Error()`, `Date()` or `Map()`.
- `JSON.stringify` replacers and `toJSON`, `JSON.parse` revivers.
- `Date` beyond UTC methods and `now`, with one argument and ISO UTC strings only; no clock outside handlers
  (KST_CLOCK_UNAVAILABLE).
- `Map` and `Set` `forEach`, `keys`, `values`, `entries` and names outside the table. `for…of` iterates them.
- `instanceof`; `new Error(obj)`; writes to `Date`, `Set` and `Map` values.
- `String(object)`, `String(function)`, and a function in `+`, a template or the default `sort` order
  (KST_VALUE_HAS_NO_TEXT).
- `in` for a member the realm prototype has and strict code has no row for: `"toString" in {}`,
  `"toSorted" in []`, `"call" in f`.
- An error's `stack`, read or tested with `in`, on an error strict code created (`new Error()`) or the
  interpreter raised, and `new Error(message, { cause })`: neither error has a `stack` or `cause`,
  where a native one does.
- A host Symbol's `Symbol.prototype` members (`description`, `toString`); other keys read `undefined`,
  and `typeof` and the native conversion `TypeError` run.

### Semantic differences

Both profiles, at run time:

| Difference | Code |
|---|---|
| `new` on a plain function, arrow, object-literal method or bound function; only `class` constructs | KST_INTERPRETED_FORM_UNSUPPORTED |
| `prototype`, `constructor` and `__proto__` reads, writes and literal keys, apart from the relaxed minted class reads and the relaxed literal `.prototype` read on a host function ([Execution](execution.md#profiles-and-crossings)) | KST_PROTOTYPE_MEMBER_AT_RUNTIME |
| Writing a property on an interpreted function | KST_FROZEN_VALUE_MUTATED |
| A `Function` or `eval` value reached by any route | KST_PROTOTYPE_MEMBER_AT_RUNTIME |

Relaxed code coerces objects as natively in `+`, arithmetic, relational operators, `==` and `!=`,
`++`, `--` and compound assignment, templates, `join`, the default `sort` order and a comparator's
result. ToPrimitive calls the object's `Symbol.toPrimitive` with the hint when it has one, which only
a host route can define, else tries `valueOf` and `toString` in hint order and takes the first
primitive result; none gives the native `TypeError`. An authored method runs as an interpreted call
with the object as `this`, on the running frame (the activation's at module initialization), under its
fuel and call depth, and its throw is catchable. A live value converts natively. An interpreter-owned
array joins in the interpreter, charging each element; the separator converts before the cycle check,
and an array the interpreter is already joining joins as `""`, as engines do. An engine join
(`String(a)`, `encodeURIComponent(a)`, `"x".concat(a)`) and an interpreted join nested on one array
refuse KST_INTERPRETED_FORM_UNSUPPORTED, since neither sees the other's cycle check: with
`const a = [1]; a.push({ toString() { return a.join(); } })`, `String(a)` refuses where native gives
`"1,"`. The check also refuses a host conversion of an element of an array being joined that is not a
cycle natively: with `const o = { toString() { return a.join(); } }; const a = [1, o]`, `String(o)`
refuses where native gives `"1,"`.

Converting an interpreted function refuses KST_INTERPRETED_FORM_UNSUPPORTED on every route, since its text is its source:
`String(f)`, `"" + f`, `` `${f}` ``, `+f`, `[f].join()`, `[f].map(String)`, `encodeURIComponent(f)`,
`Function.prototype.toString.call(f)` and its `Reflect.apply`, a bound function, a minted class and a server function's
client call included. A function the interpreter exposes to host code owns a `Symbol.toPrimitive`
that runs native OrdinaryToPrimitive and refuses only where it reaches `Function.prototype.toString`,
so a class's own static `toString` or `valueOf` converts it as natively (`String(C)`, `C + 1`), in
interpreted and host code alike. Interpreted code that reads that `Symbol.toPrimitive`, tests it with
`in`, or lists it with `Object.getOwnPropertySymbols`, `Object.getOwnPropertyDescriptors`,
`Reflect.ownKeys` or `Object.getOwnPropertyDescriptor(f, Symbol.toPrimitive)` refuses KST_INTERPRETED_FORM_UNSUPPORTED, since
native functions have none. A method reference converts as the native member it names (`"" + [].push`), and compares
as it in `===`, `==`, `switch`, `Object.is` and `includes`/`indexOf`, so a stored copy equals a fresh read
(`this.pub === a.push`) and `[].push === [1].push`, on both profiles; strict `Set` and `Map` keys still
differ (BUGS #1510). A host call that throws
`DataCloneError` on arguments reaching an interpreted function (`structuredClone({ f })`) refuses
KST_INTERPRETED_FORM_UNSUPPORTED, since the native message names the function by its source. A bound stdlib method held as a
conversion method refuses KST_INTERPRETED_FORM_UNSUPPORTED. An object as a property key or as a string or array method's
scalar argument (`"abc".slice(o)`) refuses KST_INTERPRETED_FORM_UNSUPPORTED.

An anonymous function takes its name as natively (NamedEvaluation) from a variable or pattern
initializer, a default, an `=` assignment to a name, an object-literal key (a Symbol key as
`[description]`) and a class field; any other anonymous function's `name` is `""`, both profiles. In
relaxed code `in` answers as natively: an own key and a key on the realm prototype that a read finds
(`"toString" in {}`, `"map" in []`) are present, and `prototype` is absent on arrows, methods, async
and bound functions. A key whose read refuses refuses the same way (`"constructor" in {}` KST_PROTOTYPE_MEMBER_AT_RUNTIME),
and a key natively present that the interpreter does not model refuses KST_INTERPRETED_FORM_UNSUPPORTED.

Symbol property keys run in relaxed code on interpreter-owned records and arrays, as computed literal
keys, methods (named `[description]`) and member reads and writes, and on live values with `[[Get]]` and
`[[Set]]`, so `res.body[Symbol.asyncIterator]()` runs. A key read misses the prototype as other keys do,
except that `in` and a read of plain data the realm prototype holds (`Symbol.toStringTag` of a `Map`)
answer natively. Spread and rest copy enumerable own Symbol keys after the string keys; `Object.keys`,
`JSON.stringify`, `Object.freeze` and host crossings are native, since the record is an ordinary object
that crosses by identity. A template, `+`, `join` or default `sort` on a Symbol throws the native,
catchable `TypeError`; a record converts with its own `Symbol.toStringTag`. A Symbol's members
(`description`, `toString`) are the realm's. Strict code refuses a Symbol key KST_INTERPRETED_FORM_UNSUPPORTED.

Relaxed only, at run time:

| Difference | Code |
|---|---|
| An authored key site, an object-literal key, a member write on any receiver or an object spread or rest copying an enumerable key, defining `Symbol.toPrimitive`, `hasInstance`, `species`, `replace`, `match`, `matchAll`, `search`, `split`, `isConcatSpreadable` or `unscopables`. A host route such as `Object.defineProperty` still defines them | KST_INTERPRETED_FORM_UNSUPPORTED |
| `for…of`, spread or array destructuring of an interpreter-owned array with an own `Symbol.iterator`: the array iterates by index, so the method would be ignored. With effects analysis on, a hand-written iterator refuses KST_UNSUPPORTED_SOURCE_FORM at publish first | KST_INTERPRETED_FORM_UNSUPPORTED |
| A Symbol-keyed method of an interpreter-owned value's realm prototype other than an array's `Symbol.iterator`: `""[Symbol.iterator]`, `(() => 1)[Symbol.hasInstance]` | KST_INTERPRETED_FORM_UNSUPPORTED |
| `instanceof` with a closure on the right | KST_INTERPRETED_FORM_UNSUPPORTED |
| A server continuation or callback after its invocation drained: floating work (an async call not awaited, a host Promise's `then`, `catch` or `finally` callback) holds the frame and finishes after the answer, an HTTP entry's after its body settled, so this is work that outlives the invocation deadline (a running segment refuses at its next checkpoint), a callback host code calls later with nothing held (a generator's `next`, `throw` or `return` included), or one subscribed indirectly (`Promise.prototype.then.call(p, cb)`, a bound callback); a resumption after its run was superseded | KST_SERVER_DEADLINE_EXCEEDED, KST_CALLABLE_OUTSIDE_INVOCATION, KST_INTERPRETER_EVALUATION_INVALID |
| A `finally` containing `await`, `for await` or `yield` is skipped on a host abort | the abort |
| A `for await` a host abort or a refused continuation ends does not call the iterator's `return`, so no iterator code runs after the invocation ended and a stream's reader, `res.body`'s included, stays locked | the abort, KST_SERVER_DEADLINE_EXCEEDED, KST_CALLABLE_OUTSIDE_INVOCATION |

Two relaxed differences have no diagnostic, both seen only by host code. Host code listing an exposed
function's own keys (a package's `Reflect.ownKeys(f)`) sees its `Symbol.toPrimitive`, where native
lists none: the refusal must live on the function, because host code converts it without the
interpreter, and moving it to a prototype would change `Object.getPrototypeOf(f)` instead. Host code
that applies `Function.prototype.toString` to the exposed function itself, as
`[f].map(toString.call.bind(toString))` does, returns the host wrapper's source: the engine reads a
function's text without consulting the function, and the interpreter refuses only the calls it makes.

Strict only, at run time:

| Difference | Code |
|---|---|
| Object coercion in operators: `({}) < 1`, `-{}`, `+[]`, `[] == 0`, `o++`; `"" + {}` and `` `${[1]}` `` run | KST_INTERPRETED_FORM_UNSUPPORTED |
| `+`, a template or the default `sort` order on a record with its own `toString` or `valueOf`, or an array with its own `toString`, `join` or `valueOf`, nested ones included, even where native would not call it: `` `${{ valueOf() { return 1; } }}` ``. An uncaught throw reports such a record as `[object Object]` | KST_INTERPRETED_FORM_UNSUPPORTED |
| A Proxy, own accessor or non-plain object crossing | KST_INTERPRETED_FORM_UNSUPPORTED |
| A class instance or accessor-bearing prototype chain crossing | KST_CLASS_INSTANCE_AT_STRICT_CROSSING |
| A relaxed handle or executable value entering strict | KST_RELAXED_VALUE_AT_STRICT_CROSSING |
| A callback invoked after the host call it was passed to returned | KST_INTERPRETER_EVALUATION_INVALID |

### In-place update

An in-place relaxed update ([State-preserving client update](execution.md#state-preserving-client-update))
re-runs only the initializers it re-evaluates and keeps every other cell. Kept cells and objects keep
their current values, runtime changes since load included: that is the update's purpose. The update
must match a fresh start of the target whose kept state holds those values. The interpreter performs
every read and write authored code makes, so a runtime guard (`update-guard.ts`) checks each one, and
the update falls back to a fresh instance (`module-state-written`, detail naming the statement and the
`module#binding` or member) where the result could differ.

An update may keep its target and name changed environment rows (`changedAmbientRows`,
`instance-runtime.ts`; [Environment changes](project.md#environment-changes)): `process` on the server
and `import.meta.env` on both projections, each with its new deeply frozen value. A named row is a
changed value for every module: a declaration whose load-time code reads it, directly or through a
function it calls, re-evaluates, re-runs or falls back by the rules below, and a function body reads the
new row at its next call. On the server a read of `globalThis`, whose record holds `process`, reads
`process` unless it reads another row by a literal key (`globalThis.crypto`). The update binds the new
rows before it re-evaluates anything; a revert or a throwing apply binds the replaced ones again. Only an
`import.meta.env` expression reads that row: on the client a load-time read of the same object as
`globalThis[Symbol.for("karst.public-env.v1")]` is not tracked, so its declaration keeps the object it
read. A name that is no frozen-data row of the table, or a value that is not deeply frozen, fails KST_INTERPRETER_EVALUATION_INVALID.

While modules load, a log records, for each cell and object member a top-level statement writes, the
last statement that wrote it, and what each statement wrote outside the objects it allocated. It also
records what host code can reach: the receiver and arguments of every host call other than a realm
built-in's, the listed ones below included (`createRouter` keeps its config); what an interpreted
callback returns or throws to host code while one runs; and a value interpreted code stores (a
member write, `Object.assign`, `Object.defineProperty`, `push`, `Map.set`) into an object or
function already in reach, a realm value, or a host value the interpreter did not allocate. From
each, it follows the elements of an array, the entries of a `Map` or `Set`, and the own data
properties and non-built-in prototype of every other object or class constructor except a host
value the interpreter did not allocate (a `JSON.parse` with a reviver allocates what it parses).
Those objects, and every host value the program holds other than a realm built-in, count as written
by the last statement that called a host function outside the list below. That call is recorded
against its statement too. A host value the interpreter did not allocate may read what host code can
reach (a `Proxy` forwards to its target, a store proxy to the object it wraps), so it also counts as
written by the last statement that wrote an object in reach the interpreter allocated. Preparation then falls back when:

- a top-level statement, or the initializer of a kept `let`/`var` that calls or writes, reads a
  changed value;
- a re-evaluated or removed declaration's initializer, or a removed module's statement, wrote or handed
  out state at load that the update keeps; state a re-evaluated or removed declaration, or a removed
  module, created is discarded with it;
- a kept statement moved past another;
- the export list of a module whose namespace an `import()` built changed, or the module is gone: a
  namespace lists the exports it was made with (`roster-changed`, detail
  `namespace exports of <path> differ`). A module no `import()` has reached yet has no namespace.

The re-run of the changed declarations and added modules runs in target order under the guard. An
object or cell is the re-run's own when the interpreter allocated it during the re-run; realm values
(the ambient rows: `Math`, `JSON`, `Object`, and every object of a frozen environment row) are not
state, though writing one is a write. The re-run
aborts, rolls back and falls back when authored code:

- writes a kept cell, other than initializing a re-declared one, or a member of a kept object, deep,
  through `this` or a mutating built-in (`push`, `Object.assign`, `Map.set`) included; iterating a
  kept value other than an array, typed array, Map, Set, `URLSearchParams` or `Headers` (`[...it]`,
  `for...of`) writes it, as does `Array.from(it)` of a built-in iterator, and a string method given a
  RegExp (`replace`, `match`, `split`) writes the RegExp's `lastIndex`;
- reads a cell or member that a load-time statement after the re-run statement wrote; a native
  conversion (a template, `+`, a comparison) and an iteration read the whole value. The guard does not
  walk a host object, so after any later object write, reading a kept one whole falls back. A
  load-time write to an object host code created, to a member or whole (`Object.assign`,
  `Object.defineProperty`), counts as a host call: a typed-array element write writes the buffer
  every other view of it reads. A host built-in's copy counts too, so `cfg.b = 2` after
  `cfg = structuredClone(x)` makes a re-run of an earlier statement that reads an object host code
  holds fall back;
- calls or constructs a host function (a host base class's `super(...)` included), starts an async
  function, renders JSX or runs a strict module's function. Host code runs outside the guard, so
  only these calls run:
  - realm built-ins that keep nothing (`Math`, `JSON` except a parse with a reviver, `Object.keys`,
    `String`, string, array, `Map` and `Set` methods, `new Map(xs)`, `new Array(n)`), which read their
    receiver and arguments and write one of them as above; a copying constructor (`new Map(xs)`,
    `new Error(m, opts)`) reads its arguments whole, through their non-built-in prototypes, as it
    reads them by `[[Get]]`. The `Intl` formatter constructors
    (`NumberFormat`, `DateTimeFormat`, `Collator`, `PluralRules`, `RelativeTimeFormat`,
    `ListFormat`, `Segmenter`, `DisplayNames`) copy their options as `new Map(xs)` copies its
    entries, and the formatter is the re-run's own; their methods (`format` and `compare` included,
    which a getter binds) read the formatter and arguments, and `formatToParts`, `resolvedOptions`
    and `segment` return new objects;
  - output and nondeterministic sources (`console`, `Date.now`, `Math.random`,
    `crypto.randomUUID`), which differ from a fresh start either way; a function the page holds on
    `console` at the call (the shell's page-event wrapper of `error` and `warn`) is output as the
    method it replaced is;
  - the reactive factories the record's import rows name (`createSignal`, `createMemo`,
    `createStore`, `createAsync`, solid-js `action` and similar, not effects), given only interpreted
    functions or read-only ones; their callbacks run under the guard while the factory runs;
  - the builders the import rows name under the same condition: `createContext`, `createRouter`,
    `fileRoutes` (`@solidjs/router/fs`) and the link preload strategies (`intentPreload`,
    `tapPreload`, `viewportPreload`, `eagerPreload`). Each builds a value from its arguments (a
    context provider holds its default value; a page's component handle comes from the slot
    registry, as on a fresh start); the Router subscribes to history, links and preloading when it
    mounts. A builder reads what it is given outside the guard (`fileRoutes` copies each route
    config), so the guard reads its arguments whole, deep through own data, accessors and
    prototypes, and what each interpreted callback it calls returns (the manifest's `require`
    closures), and aborts when a later load-time statement wrote an object so read, host code's
    writes counted as above (a page's `route` config, which the Router was handed at load, after a
    later module called unlisted host code); when it reaches an object host code holds (a store, a
    `Map`, a host function other than a builder's result), whose reads it cannot see, while any
    later statement wrote an object; and when a callback writes an object the builder already read.
    A later write or host call the builder cannot reach (`seen.push(x)`, a page's module-scope
    `action(...)`) leaves it in place;
  - the catalog's `v` builders (`karst/catalog`, valibot 1.4.2, pinned by the catalog's roster
    test): every function member of `v` except the global and message stores, the runners (`parse`,
    `safeParse`, `parser`, `safeParser`, their `Async` forms, `is`, `assert`), `cache`,
    `cacheAsync`, `getDefault`, `getDefaults*`, `getFallback`, `getFallbacks*`, `flatten`,
    `summarize`, `getDotPath`, `ValiError` and the `_` internals, marked when `v` resolves. Each
    reads only its arguments, writes only objects it creates, and stores its callbacks unrun. At
    load they are listed calls; a re-run reads their arguments as a builder's above, walks no
    builder function (each schema holds its builder as `reference`), and reads `v` itself as no
    state, so a later unlisted host call does not make `v.x` late. A schema built at load is host
    code's: an edit reading it after a later load-time object write or unlisted host call falls
    back;
  - the read-only function a factory returned (a signal getter, a memo), recorded when it returns;
    a re-run's call of one, or a realm built-in given one (`Array.from(xs, count)`), reads as a
    read of a host value does, so a later load-time setter call (`setCount(5)`) falls back;
  - a Router query declaration's own constructor and wrapper calls;
  - the registering rows: Router `formAction` and its deprecated alias `action`, which put their
    result in the Router's action registry (url to action, which form submits read), and
    `withOptimism` (`karst/reactive-data`), which writes the action it is given. They are listed
    host calls at load too. A re-run calls a Router row only under a registration journal
    (`InstanceEnvironment.registrations`), which the client instance and the server Worker install.
    The journal snapshots the registry when the re-run first registers, or at the end of the re-run
    when the update discards an action registered at load. The journal also hears each load-time
    `action` call and keeps what the url held before the instance first registered it (a library's
    action, or nothing), which the patched Router records per action (`_$actionPrior`). A revert
    restores each key the re-run changed that still holds the re-run's action, or that no longer
    holds anything (an owner's cleanup deleted a later registration); a key code registered again
    after the re-run, still held, stays, on the rule that such code is kept code, which holds the
    key under the saved code too. Unowned code only the preview has breaks the rule: its
    registration outlives the revert. The commit gives each url an
    action a re-evaluated or removed declaration, or a removed module, made back to that earlier
    holder. When a fresh client instance replaces the running one, the replaced instance's urls go
    back to their earlier holders just before the fresh load (or at the commit when nothing loads),
    so the replaced instance's forms find no action of its own from then until the reveal; the
    replaced instance's actions return where nothing registered since when the fresh instance is
    abandoned, and a load that fails gives its urls back the same way. The server's Router
    registers nothing, so there the attempt is empty. A re-run calls `withOptimism` only on an action the same re-run made.
    With a journal, an action's load-time escape belongs to the statement that called the Router
    row (for `withOptimism`, the statement whose Router row call made its argument), so
    re-evaluating that statement does not fall back by rule 2.
    When the re-run ends, the update falls back when a discarded statement registered an action at
    load and no journal exists (`… registered an action at load, which no registration journal
    drops`). On the client the journal refuses when an action the re-run made is not in a journaled
    registry under its url (`action <url> is not in an action registry the update journals`), and
    when a key the re-run set or the commit gives back is also registered by kept code (`action
    <url> is also registered by code the update keeps; a fresh start's module order decides which
    one holds it`), and when an action kept code registered no longer holds its url (a library new
    in the release registered over it at install, before the project, as a fresh start would not:
    `action <url> of code the update keeps no longer holds its url; a fresh start decides which
    registration holds it`).

A host callback called during the re-run is interpreted code, so its writes hit the guard. A guard abort
that host code catches still aborts. `createMemo(() => todos().filter((t) => t.done).length)`,
`Math.max(...xs())`, `[config.base, k].join("/")` and the file-routes Router when a page is added or
its `route` export changes update in place; `wrap.s.n++` on a kept object,
`"a".replace("a", rep)` whose `rep` writes a kept `let`, `snap = st.ready` before `st.ready = true`,
`` `${xs}` `` before `xs.push(5)`, a read of a map a later `fill(m)` fills, `setCount(count() + 1)`,
`setStore(...)` and a package's `register()` fall back. On the client the application's slots that
re-render are chosen before the update runs, so a guard abort there restores the running revision and
the document reloads exactly into the target, a fresh mount. The reload queues behind queued patches
and is dropped when a newer reveal starts first; without an exact reload port the abort fails the
update with KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE. A program mount reports the abort as KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE, as at preparation.

Limit: a preview has no fresh mount, so a candidate the guard refuses is not shown and the page keeps the saved
release until the save reloads it. An added or edited statement that calls a third-party builder
other than the catalog's `v` builders (`z.object(...)`), an added or edited module-scope
`action(...)` whose url kept code also registers, and a re-run statement that reads what a later
load-time statement handed to unlisted host code refuse KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE `module-state-written`.

Limit: host code that writes a realm built-in at load (a polyfill patching `Array.prototype`) is not tracked: a
re-run that reads that built-in sees the written value where a fresh start may not.

### Environment

[Selection and admission](execution.md#selection-and-admission) owns the SSR rule and the executor pairs.
A relaxed program's server projection has no renderer: KST_EXECUTION_PROFILE_UNSUPPORTED uc at assembly, KST_PROGRAM_SERVER_CONSTRUCT_UNSUPPORTED `jsx-unsupported`
at run time. A scoped or conflicting execution or profile directive refuses KST_EXECUTION_PROFILE_UNSUPPORTED
`unsupported-execution-directive-scope` or `conflicting-*-directives`. A strict host row bound `live`, an
unused host binding or grant, and a component binding refuse KST_EXECUTION_PROFILE_UNSUPPORTED `strict-component-binding`,
`strict-call-grant`, `unused-host-binding` or `unused-call-grant`.

### Resources

[Execution profiles and resources](execution.md#execution-profiles-and-resources) gives the budgets. Fuel is
an early coded stop for runaway interpreted code, not a cost cap: 1,000,000 is about 55 ms of a plain loop on
local `workerd`. What the budgets admit, measured in the relaxed evaluator with the server table, for
`for (let i = 0; i < n; i++) s = s + i`, the same with `s + Math.floor(i / 2)`, and an argument array `a`
through `[...a].map(x => x + 1)` and `[...a].filter(x => x % 2 === 0).map(x => ({ v: x }))`:

| Budget | Approximate reach |
|---|---|
| Application server invocation, 1,000,000 fuel | 83,000 loop iterations, 47,000 with `Math.floor`, 99,000 elements through the map, 58,000 through the filter and map |
| Program server invocation, 100,000 fuel | 8,300 loop iterations, 4,700 with `Math.floor`, 9,900 elements through the map, 5,800 through the filter and map |
| Application server activation (every module's initialization together), 1,000,000 fuel | 83,000 loop iterations; a module-level table of 5,000 `{ i, d }` rows |
| Program server activation, 10,000 fuel | 830 loop iterations |

Fuel does not meter host work, so a catastrophic pattern blocks until the wall deadline ends the run,
and typed-array and `ArrayBuffer` sizes (`new Uint8Array(n)`, `Uint8Array.from({ length: n })`,
`resize`) allocate natively, uncharged, up to the engine's limit.
`replace` and `replaceAll` charge a string pattern and replacement at the exact result before building it, and
a callback's result as it returns. A RegExp with a replacement string charges after the call, so one call can
amplify up to the engine's string limit before its charge.

Depth limits refuse KST_EVALUATION_DEPTH_EXCEEDED: 256 calls; tree-walk nesting 1,000, which stops `1 + r(k - 1)` in a
conditional between 200 and 250 calls and converting an array nested about 200 deep, where native
converts until its stack runs out; 128 nested host-to-interpreted entries. Host stack exhaustion
refuses KST_HOST_STACK_EXHAUSTED, uncatchably, in strict and relaxed evaluation alike: in the evaluator's own frames
inside a nested entry, or in a host call, host callback or conversion the evaluator makes, where an
authored `catch` never receives the host's error; an `await` of a host rejection carrying one refuses
too. A rejection handler (`.catch`, `.then(_, h)`, `Promise.allSettled`) receives it as a value, after
the stack unwound. The engine's overflow error from any realm qualifies by its exact message;
another `RangeError` (`new Array(-1)`, `toFixed(200)`) stays catchable.

## Decisions

- The update guard admits the catalog's pinned valibot builders by identity, minus a deny list:
  they read only their arguments, and module-scope schemas are how form pages are written.
  Rejected: a catalog-declared "pure builder" marker (no second library needs it); treating
  library results as interpreter-allocated (changes `Intl` and `JSON` results too); zod
  (server-only, keeps a global registry).
