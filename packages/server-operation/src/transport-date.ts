/** Native transport snapshots carry only an exact Date's finite milliseconds. */
const getTime = Date.prototype.getTime;

export function transportDateMilliseconds(value: object): number | undefined {
  if (Object.getPrototypeOf(value) !== Date.prototype || Reflect.ownKeys(value).length !== 0) {
    return undefined;
  }
  const milliseconds = getTime.call(value);
  return Number.isFinite(milliseconds) ? milliseconds : undefined;
}
