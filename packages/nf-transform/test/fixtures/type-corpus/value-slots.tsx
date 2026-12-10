// Types in every value-side slot. Each slot holds TypeAnn text (or atoms) today.
import { createSignal } from "solid-js";

export const annotated: number = 1;
let declaredOnly: string | undefined;
export function typed<T extends object = {}>(x: T, y?: string, ...rest: number[]): T | undefined {
  void y;
  void rest;
  void declaredOnly;
  return x;
}
export const arrow = <T,>(x: T): T[] => [x];
export const functionExpr = function <T>(x: T): T {
  return x;
};
export const methods = {
  method<T>(x: T): T {
    return x;
  },
};
export const called = typed<{ a: number }>({ a: 1 });
export const constructed = new Map<string, number>();
export const chained = methods.method?.<string>("x");
export const asserted = (1 as unknown) as number;
export const constant = [1, 2] as const;
export const nonNull = (declaredOnly as string | undefined)!;
export const [count, setCount] = createSignal<number>(0);
export function safely(): void {
  try {
    typed({});
  } catch (error: unknown) {
    void error;
  }
}
export function Box<T>(props: { value: T; render: (value: T) => string }) {
  return <div>{props.render(props.value)}</div>;
}
export function Usage() {
  return <Box<number> value={1} render={(value: number): string => String(value)} />;
}
export type Alias<T extends string | number = string> = { value: T };
export interface Extended<T = unknown> extends Alias<string>, Iterable<T> {
  extra: T;
}
