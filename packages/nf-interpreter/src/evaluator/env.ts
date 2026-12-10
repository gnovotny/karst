import type { NormNode } from "@karst/nf-core";

import {
  initializedBindingCell,
  isPendingBindingCell,
  lexicalBindingCell,
  type BindingCell,
} from "./cell";
import { err } from "./errors";

const MODULE_ROOT: object = Object.freeze({});

/**
 * Lexical scope chain. Ordinary bindings appear when declared; switch scopes
 * explicitly allocate TDZ cells.
 */
export class Scope {
  // `#private` so a host that somehow holds a Scope cannot read the
  // binding table or walk `parent` to sibling injected capabilities.
  // TypeScript `private` is a compile-time own key and is not a fence.
  readonly #bindings = new Map<string, BindingCell>();
  /** Declaring node per binding, when the declarer supplied one. */
  #declarations: Map<string, NormNode> | undefined;
  readonly #parent: Scope | undefined;
  /**
   * Relaxed mode: {@link MODULE_ROOT} on a linked-module lexical root; on the
   * invocation scope of a closure created directly in one, that closure.
   */
  #invoker: object | undefined;
  /** A linked-module root: the locals its module's value `import * as` declarations bind. */
  #namespaceImports: ReadonlySet<string> | undefined;

  constructor(parent?: Scope) {
    this.#parent = parent;
  }

  child(): Scope {
    return new Scope(this);
  }

  /** Mark a linked-module lexical root (relaxed `createModuleScope`). */
  markModuleRoot(): void {
    this.#invoker = MODULE_ROOT;
  }

  /** A closure's invocation scope; it names `closure` when this scope is a module root. */
  invocationChild(closure: object): Scope {
    const scope = new Scope(this);
    if (this.#invoker === MODULE_ROOT) scope.#invoker = closure;
    return scope;
  }

  /**
   * Set a linked-module root's namespace-import locals, returning the previous set. Program
   * instantiation sets them, and an in-place update replaces them with its target module's.
   */
  setNamespaceImports(locals: ReadonlySet<string> | undefined): ReadonlySet<string> | undefined {
    const previous = this.#namespaceImports;
    this.#namespaceImports = locals;
    return previous;
  }

  /** Whether `name` resolves here to a namespace import: one no inner binding shadows. */
  isNamespaceImport(name: string): boolean {
    const scope = this.declaringScope(name);
    return scope !== undefined && scope.#namespaceImports?.has(name) === true;
  }

  /** The module-level closure whose invocation lexically encloses this scope, if any. */
  nearestInvoker(): object | undefined {
    let scope: Scope | undefined = this;
    while (scope !== undefined) {
      const invoker = scope.#invoker;
      if (invoker !== undefined) return invoker === MODULE_ROOT ? undefined : invoker;
      scope = scope.#parent;
    }
    return undefined;
  }

  /**
   * Attachment accessor resolution: walk this chain innermost first and stop at the linked-module
   * root, whose bindings (and the ambient root's) are not declaration-local. The first defined
   * result of `visit` ends the walk.
   */
  resolveLocal<T>(visit: (scope: Scope) => T | undefined): T | undefined {
    for (
      let scope: Scope | undefined = this;
      scope !== undefined && scope.#invoker !== MODULE_ROOT;
      scope = scope.#parent
    ) {
      const found = visit(scope);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  /** This scope's own cell for `name`, without walking its parents. */
  ownCell(name: string): BindingCell | undefined {
    return this.#bindings.get(name);
  }

  /** The node that declared this scope's own binding `name`, when the declarer supplied one. */
  ownDeclaration(name: string): NormNode | undefined {
    return this.#declarations?.get(name);
  }

  /** Runtime ownership lookup without exposing scope bindings or parents. */
  isWithin(root: Scope): boolean {
    let scope: Scope | undefined = this;
    while (scope !== undefined) {
      if (scope === root) return true;
      scope = scope.#parent;
    }
    return false;
  }

  /** What `roots` holds for the innermost scope of this chain it holds, without exposing parents. */
  withinAny<T>(roots: WeakMap<Scope, T>): T | undefined {
    for (let scope: Scope | undefined = this; scope !== undefined; scope = scope.#parent) {
      const found = roots.get(scope);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  declare(name: string, value: unknown, mutable: boolean, node?: NormNode): void {
    this.declareCell(name, initializedBindingCell(value, mutable, name), node);
  }

  predeclareLexical(name: string, mutable: boolean, node?: NormNode): void {
    this.declareCell(name, lexicalBindingCell(mutable, name), node);
  }

  /**
   * Bind a `let`/`const` as its declaration runs: initialize the cell this
   * scope allocated in its temporal dead zone (`predeclareLexical`), or
   * declare it when none was allocated (a `for` head, a parameter scope).
   */
  bindLexical(name: string, value: unknown, mutable: boolean, node?: NormNode): void {
    const own = this.#bindings.get(name);
    if (own !== undefined && isPendingBindingCell(own)) {
      own.initialize(value, node);
      return;
    }
    this.declare(name, value, mutable, node);
  }

  declareCell(name: string, cell: BindingCell, node?: NormNode): void {
    if (this.#bindings.has(name))
      err("KST_INTERPRETER_EVALUATION_INVALID", `redeclaration of ${name}`, node);
    this.#bindings.set(name, cell);
    if (node !== undefined) (this.#declarations ??= new Map()).set(name, node);
  }

  /**
   * Remove this scope's own binding `name`. Program in-place update only
   * (instance runtime, which holds the cell): a module declaration or import
   * the target revision removes, restored when the update reverts.
   */
  undeclare(name: string): void {
    if (!this.#bindings.delete(name))
      err("KST_INTERPRETER_EVALUATION_INVALID", `no own binding ${name} to remove`);
    this.#declarations?.delete(name);
  }

  /**
   * Replace the declaring node of this scope's own binding `name`, returning
   * the previous one. Program in-place update only: a changed declaration
   * keeps its cell, and JSX classification reads its current declaration.
   */
  redeclare(name: string, node: NormNode | undefined): NormNode | undefined {
    if (!this.#bindings.has(name))
      return err("KST_INTERPRETER_EVALUATION_INVALID", `no own binding ${name} to redeclare`);
    const previous = this.#declarations?.get(name);
    if (node === undefined) this.#declarations?.delete(name);
    else (this.#declarations ??= new Map()).set(name, node);
    return previous;
  }

  /**
   * The node that declared the binding `name` resolves to: `undefined` when
   * unbound or declared without a node (stdlib, parameters, imports).
   */
  declarationOf(name: string): NormNode | undefined {
    let scope: Scope | undefined = this;
    while (scope) {
      if (scope.#bindings.has(name)) return scope.#declarations?.get(name);
      scope = scope.#parent;
    }
    return undefined;
  }

  /** The scope whose own table binds `name`, or `undefined` when unbound. */
  declaringScope(name: string): Scope | undefined {
    let scope: Scope | undefined = this;
    while (scope) {
      if (scope.#bindings.has(name)) return scope;
      scope = scope.#parent;
    }
    return undefined;
  }

  private find(name: string): BindingCell | undefined {
    let scope: Scope | undefined = this;
    while (scope) {
      const b = scope.#bindings.get(name);
      if (b) return b;
      scope = scope.#parent;
    }
    return undefined;
  }

  has(name: string): boolean {
    return this.find(name) !== undefined;
  }

  /** Mutability of the binding `name` resolves to; `undefined` when unbound. */
  isMutable(name: string): boolean | undefined {
    return this.find(name)?.mutable;
  }

  get(name: string, node?: NormNode): unknown {
    const b = this.find(name);
    if (!b) err("KST_UNBOUND_IDENTIFIER_AT_RUNTIME", `${name} is not bound`, node);
    return b!.read(node);
  }

  /** `typeof x` must not throw on unresolvable references. */
  tryGet(name: string, node?: NormNode): unknown {
    return this.find(name)?.read(node, "typeof");
  }

  initialize(name: string, value: unknown, node?: NormNode): void {
    const b = this.find(name);
    if (!b)
      err("KST_INTERPRETER_EVALUATION_INVALID", `${name} has no allocated module binding`, node);
    b!.initialize(value, node);
  }

  assign(name: string, value: unknown, node?: NormNode): void {
    const b = this.find(name);
    if (!b) err("KST_UNBOUND_IDENTIFIER_AT_RUNTIME", `${name} is not bound`, node);
    b!.write(value, node);
  }
}
