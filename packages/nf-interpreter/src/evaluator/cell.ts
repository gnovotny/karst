import type { NormNode } from "@karst/nf-core";

import { InterpError, InterpretedException } from "./errors";
import { GUARD } from "./update-guard";

type CellState = "uninitialized" | "initialized" | "retired";

export interface BindingCell {
  readonly mutable: boolean;
  read(node?: NormNode, mode?: "value" | "typeof"): unknown;
  initialize(value: unknown, node?: NormNode): void;
  write(value: unknown, node?: NormNode): void;
  retire(): void;
}

const BINDING_ERRORS = new WeakSet<object>();

function authoredError(name: "ReferenceError" | "TypeError", message: string): object {
  const error = Object.freeze({ name, message });
  BINDING_ERRORS.add(error);
  return error;
}

/** The interpreter's own catchable binding errors (TDZ, const assignment). */
export const isBindingError = (value: unknown): boolean =>
  typeof value === "object" && value !== null && BINDING_ERRORS.has(value);

/**
 * A read or write of a lexical binding in its temporal dead zone, and a write
 * to a `const` or an import, throw what native code throws (V8's messages):
 * a catchable `ReferenceError` / `TypeError` the authored `catch` binds. Every
 * binding cell (module, function-local, block and switch) shares these.
 */
function tdzError(name: string | undefined, node?: NormNode): InterpretedException {
  return new InterpretedException(
    authoredError("ReferenceError", `Cannot access '${name ?? "binding"}' before initialization`),
    node,
  );
}

function constantError(node?: NormNode): InterpretedException {
  return new InterpretedException(
    authoredError("TypeError", "Assignment to constant variable."),
    node,
  );
}

class ValueCell implements BindingCell {
  #state: CellState;
  #value: unknown;
  #mutable: boolean;
  /** The update-guard epoch this cell was allocated in (`update-guard.ts`); 0 outside a guard. */
  born = GUARD.active?.epoch ?? 0;

  constructor(
    mutable: boolean,
    initialized: boolean,
    value: unknown,
    private readonly bindingName?: string,
  ) {
    this.#mutable = mutable;
    this.#state = initialized ? "initialized" : "uninitialized";
    this.#value = value;
  }

  get mutable(): boolean {
    return this.#mutable;
  }

  /** Program in-place update only (`swapModuleCellState`). */
  swap(next: ModuleCellState): ModuleCellState {
    const previous: ModuleCellState = {
      state: this.#state,
      value: this.#value,
      mutable: this.#mutable,
    };
    this.#state = next.state;
    this.#value = next.value;
    this.#mutable = next.mutable;
    return previous;
  }

  read(node?: NormNode, _mode: "value" | "typeof" = "value"): unknown {
    if (this.#state === "retired") {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "read from retired module binding",
        node,
      );
    }
    if (this.#state === "uninitialized") throw tdzError(this.bindingName, node);
    if (GUARD.active?.mode === "rerun") GUARD.active.readCell(this, this.born);
    return this.#value;
  }

  /** Whether the binding is allocated and still in its temporal dead zone. */
  pending(): boolean {
    return this.#state === "uninitialized";
  }

  initialize(value: unknown, node?: NormNode): void {
    if (this.#state === "retired") {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "initialize of retired module binding",
        node,
      );
    }
    if (this.#state === "initialized") {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "module binding initialized more than once",
        node,
      );
    }
    GUARD.active?.cell(this, this.born, true);
    this.#value = value;
    this.#state = "initialized";
  }

  write(value: unknown, node?: NormNode): void {
    if (this.#state === "retired") {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "write to retired module binding",
        node,
      );
    }
    if (this.#state === "uninitialized") throw tdzError(this.bindingName, node);
    if (!this.#mutable) throw constantError(node);
    GUARD.active?.cell(this, this.born, false);
    this.#value = value;
  }

  retire(): void {
    this.#state = "retired";
    this.#value = undefined;
  }
}

/**
 * One module cell's complete state. A program in-place update
 * rebinds a changed declaration in its existing cell, so every scope
 * and import alias that holds the cell reads the new binding, and restores
 * the saved state when the update reverts.
 */
export interface ModuleCellState {
  readonly state: CellState;
  readonly value: unknown;
  readonly mutable: boolean;
}

/** Replace a module cell's state, returning the previous one. Instance runtime only. */
export function swapModuleCellState(cell: BindingCell, next: ModuleCellState): ModuleCellState {
  if (!(cell instanceof ValueCell))
    throw new InterpError(
      "KST_INTERPRETER_EVALUATION_INVALID",
      "only a module declaration cell can be rebound",
    );
  return cell.swap(next);
}

/** Mark a module cell an in-place update re-declares as allocated in `epoch`. */
export function setCellEpoch(cell: BindingCell, epoch: number): void {
  if (cell instanceof ValueCell) cell.born = epoch;
}

/** Whether `cell` is an allocated lexical binding still in its temporal dead zone. */
export function isPendingBindingCell(cell: BindingCell): boolean {
  return cell instanceof ValueCell && cell.pending();
}

class AliasCell implements BindingCell {
  readonly mutable = false;
  #retired = false;

  constructor(private readonly target: BindingCell) {}

  read(node?: NormNode, mode: "value" | "typeof" = "value"): unknown {
    if (this.#retired) {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "read from retired module import",
        node,
      );
    }
    return this.target.read(node, mode);
  }

  initialize(_value: unknown, node?: NormNode): void {
    this.illegalWrite(node);
  }

  write(_value: unknown, node?: NormNode): void {
    this.illegalWrite(node);
  }

  retire(): void {
    this.#retired = true;
  }

  private illegalWrite(node?: NormNode): never {
    if (this.#retired) {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "write to retired module import",
        node,
      );
    }
    throw constantError(node);
  }
}

class UnavailableCell implements BindingCell {
  readonly mutable = false;
  #retired = false;

  constructor(private readonly detail: string) {}

  read(node?: NormNode): never {
    if (this.#retired) {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "read from retired dynamic module binding",
        node,
      );
    }
    throw new InterpError("KST_INTERPRETER_EVALUATION_INVALID", this.detail, node);
  }

  initialize(_value: unknown, node?: NormNode): void {
    this.invalid(node);
  }

  write(_value: unknown, node?: NormNode): void {
    this.invalid(node);
  }

  retire(): void {
    this.#retired = true;
  }

  private invalid(node?: NormNode): never {
    throw new InterpError(
      "KST_INTERPRETER_EVALUATION_INVALID",
      "dynamic module binding cannot be initialized or written",
      node,
    );
  }
}

/**
 * A relaxed client ambient row read from the realm at each use, as native
 * global lookup does (`RelaxedAmbientRealmRead`). A name the realm lacks reads
 * as native code reads an undeclared global: a catchable `ReferenceError`,
 * and `typeof` is `"undefined"`. A present name is read by `read`, the
 * evaluator's live member read, so a throwing getter is a catchable host
 * throw, from `typeof` too. Rows are read-only bindings.
 */
class RealmReadCell implements BindingCell {
  readonly mutable = false;

  constructor(
    private readonly realm: object,
    private readonly name: string,
    private readonly readLive: (node: NormNode) => unknown,
  ) {}

  read(node?: NormNode, mode: "value" | "typeof" = "value"): unknown {
    if (node === undefined)
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        `ambient row ${this.name} read without a site`,
      );
    if (!(this.name in this.realm)) {
      if (mode === "typeof") return undefined;
      throw new InterpretedException(
        authoredError("ReferenceError", `${this.name} is not defined`),
        node,
      );
    }
    return this.readLive(node);
  }

  initialize(_value: unknown, node?: NormNode): void {
    throw new InterpError(
      "KST_INTERPRETER_EVALUATION_INVALID",
      "an ambient row cannot be initialized",
      node,
    );
  }

  write(_value: unknown, node?: NormNode): void {
    throw constantError(node);
  }

  retire(): void {}
}

export function realmReadBindingCell(
  realm: object,
  name: string,
  readLive: (node: NormNode) => unknown,
): BindingCell {
  return new RealmReadCell(realm, name, readLive);
}

export function initializedBindingCell(
  value: unknown,
  mutable: boolean,
  bindingName?: string,
): BindingCell {
  return new ValueCell(mutable, true, value, bindingName);
}

/** An allocated lexical binding in its temporal dead zone (block, function body, switch). */
export function lexicalBindingCell(mutable: boolean, bindingName?: string): BindingCell {
  return new ValueCell(mutable, false, undefined, bindingName);
}

export function moduleBindingCell(mutable: boolean, bindingName?: string): BindingCell {
  return new ValueCell(mutable, false, undefined, bindingName);
}

export function readOnlyAliasCell(target: BindingCell): BindingCell {
  return new AliasCell(target);
}

export function unavailableBindingCell(detail: string): BindingCell {
  return new UnavailableCell(detail);
}
