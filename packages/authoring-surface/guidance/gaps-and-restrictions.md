# gaps-and-restrictions — global build restrictions and supported alternatives

Use the supported alternative for each unsupported form.

## JavaScript, TypeScript, and JSX

- Refused syntax (KST_UNSUPPORTED_SOURCE_FORM), with what to write instead:
  - `satisfies`: a type annotation on the declaration.
  - `for…in`: `for (const key of Object.keys(value))`.
  - `do…while`: `while`.
  - `delete`: a copy without the key, `const { removed, ...rest } = value`.
  - `??=`, `||=`, `&&=`: the plain assignment, `x = x ?? y`.
  - An object-literal getter or setter: a function or a plain property.
  - Labels, BigInt literals and `namespace` have no replacement form.
- In a `.tsx` file write a single arrow type parameter as `<T,>(x: T) => x`: TypeScript reads `<T>(x: T) => x` there as a JSX tag. A `.ts` file admits both.
- A `type` or `interface` in a function body may not reuse a name the module declares or imports as a type; rename one of them.
- `declare global` holds interfaces, type aliases and typed `var`, `let` or `const` declarations without initializer; a namespace, enum, class or function there is refused.
- Give destructured parameters their type: `load({ limit }: LoadOptions = {})`.
- A named class declaration at module top level is admitted, exported or not, with `extends` of an identifier or member path, fields, one constructor, methods, getters, setters, `super`, `#private` members, `*[Symbol.iterator]()` and `[Symbol.asyncIterator]` members, and bodiless overload signatures; TypeScript modifiers and overloads are erased. Other class forms, `#x in o` among them, refuse KST_CLASS_FORM_UNSUPPORTED, whose repair names the rewrite. `export default class` refuses KST_IMPORT_EXPORT_FORM_UNSUPPORTED. Interpreted modules refuse generator methods, `#private` members and `[Symbol.iterator]` members, and the strict profile refuses classes and overload signatures (KST_EXECUTION_PROFILE_UNSUPPORTED): such a class runs on the ESM executor.
- Class fields are not reactive; hold changing state in a signal.
- An object or array literal written directly as a JSX attribute or child value may contain spreads. A method, accessor or array hole there refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD; build that value outside the JSX. Duplicate explicit attribute names refuse.
- Interpreted modules lack a few native members: strings' `substr`, `trimLeft` and `trimRight`. Reading one refuses KST_INTERPRETED_FORM_UNSUPPORTED, which `catch` does not catch. Use `text.slice(start, end)`, `trimStart` and `trimEnd`. A `"use strict-profile"` module lacks more, including strings' `replace`, `match` and `toString`, arrays' `toSorted`, `findLast`, `keys` and `toString`, and records' `hasOwnProperty` and `toString`: there use `text.split(a).join(b)`, `items.slice().sort(...)`, `String(value)`, `items.join(",")` and `Object.hasOwn(record, key)`; it also refuses regex literals (KST_EXECUTION_PROFILE_UNSUPPORTED), where string methods such as `includes`, `startsWith` and `split` replace them.
- Export and re-export each name under its declared name, as in `export { f };` or `export { f } from "./a";`; `export *`, renames such as `export { f as g }`, and export lists in a `"use server"` module are refused.
