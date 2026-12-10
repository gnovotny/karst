export const BLOB_VALUE_REF = `sha256-${"a".repeat(64)}`;

export const CANONICAL_BLOB_VALUE = Object.freeze({
  ref: BLOB_VALUE_REF,
  name: "avatar.png",
});

export const HOSTILE_BLOB_VALUES: readonly unknown[] = Object.freeze([
  null,
  [],
  {},
  { ref: "not-a-content-hash" },
  { ref: BLOB_VALUE_REF, name: 42 },
  { ref: BLOB_VALUE_REF, extra: true },
]);
