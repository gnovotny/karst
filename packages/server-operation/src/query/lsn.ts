/** Normalize a Postgres LSN ("hi/lo" hex) to a fixed-width, lexically-ordered hex
 *  string that sorts by commit order (the change-feed join key). */
export function normalizeLsn(lsn: string): string {
  const [hi, lo] = lsn.split("/");
  const value = (BigInt(`0x${hi}`) << 32n) | BigInt(`0x${lo}`);
  return value.toString(16).padStart(16, "0");
}
