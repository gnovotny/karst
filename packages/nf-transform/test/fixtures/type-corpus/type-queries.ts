// Type queries resolve among values, including parameters; admitted in value-side slots only.
export function identity<T>(x: T): T {
  return x;
}
export const settings = { theme: { dark: true } };

export const copy: typeof identity = identity;
export const instantiated: typeof identity<string> = identity;
export const deep: typeof settings.theme.dark = true;
export const keysOf: keyof typeof settings = "theme";
export function sameAs(a: number): typeof a {
  return a;
}
export function withQuery(value: typeof settings): void {
  void value;
}
export const signatureQuery: (a: number) => typeof a = (a) => a;
export const thisQuery: typeof this = undefined;
