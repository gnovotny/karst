// @vitest-environment jsdom
// The catalog's `v` (valibot 1.4.2) is a namespace row of the in-place update guard
// (`nf-interpreter/src/evaluator/update-guard.ts`, `NAMESPACE_ROWS`): every function member not on
// its deny list (`NAMESPACE_DENIED`) updates in place as a pure builder. A valibot bump that changes
// the roster fails here until the deny list is reviewed against the new members, including that
// every member not denied calls no function argument and writes no argument while it builds,
// which admission's server-image drop (`authoring/src/publish.ts`, `loadTimeEscapes`) relies on.
import { v } from "karst/catalog";
import { expect, test } from "vitest";

/** `Object.keys` of valibot 1.4.2's namespace, in its order. */
const VALIBOT_1_4_2 = `
  BASE64_REGEX BIC_REGEX CUID2_REGEX DECIMAL_REGEX DIGITS_REGEX DOMAIN_REGEX EMAIL_REGEX
  EMOJI_REGEX HEXADECIMAL_REGEX HEX_COLOR_REGEX IMEI_REGEX IPV4_REGEX IPV6_REGEX IP_REGEX
  ISO_DATE_REGEX ISO_DATE_TIME_REGEX ISO_DATE_TIME_SECOND_REGEX ISO_TIMESTAMP_REGEX
  ISO_TIME_REGEX ISO_TIME_SECOND_REGEX ISO_WEEK_REGEX ISRC_REGEX JWS_COMPACT_REGEX MAC48_REGEX
  MAC64_REGEX MAC_REGEX NANO_ID_REGEX OCTAL_REGEX RFC_EMAIL_REGEX SLUG_REGEX ULID_REGEX
  UUID_REGEX ValiError _addIssue _cloneDataset _formatCase _getByteCount _getGraphemeCount
  _getLastMetadata _getStandardProps _getWordCount _isLuhnAlgo _isValidObjectKey _joinExpects
  _stringify any args argsAsync array arrayAsync assert awaitAsync base64 bic bigint blob
  boolean brand bytes cache cacheAsync check checkAsync checkItems checkItemsAsync config
  creditCard cuid2 custom customAsync date decimal deleteGlobalConfig deleteGlobalMessage
  deleteSchemaMessage deleteSpecificMessage description digits domain email emoji empty
  endsWith entries entriesFromList entriesFromObjects enum enum_ everyItem exactOptional
  exactOptionalAsync examples excludes fallback fallbackAsync file filterItems findItem finite
  flatten flavor forward forwardAsync function function_ getDefault getDefaults
  getDefaultsAsync getDescription getDotPath getExamples getFallback getFallbacks
  getFallbacksAsync getGlobalConfig getGlobalMessage getMetadata getSchemaMessage
  getSpecificMessage getTitle graphemes gtValue guard hash hexColor hexadecimal imei includes
  instance integer intersect intersectAsync ip ipv4 ipv6 is isOfKind isOfType isValiError isbn
  isoDate isoDateTime isoDateTimeSecond isoTime isoTimeSecond isoTimestamp isoWeek isrc
  jwsCompact keyof lazy lazyAsync length literal looseObject looseObjectAsync looseTuple
  looseTupleAsync ltValue mac mac48 mac64 map mapAsync mapItems maxBytes maxEntries
  maxGraphemes maxLength maxSize maxValue maxWords message metadata mimeType minBytes
  minEntries minGraphemes minLength minSize minValue minWords multipleOf nan nanoid never
  nonEmpty nonNullable nonNullableAsync nonNullish nonNullishAsync nonOptional
  nonOptionalAsync normalize notBytes notEntries notGraphemes notLength notSize notValue
  notValues notWords null null_ nullable nullableAsync nullish nullishAsync number object
  objectAsync objectWithRest objectWithRestAsync octal omit optional optionalAsync parse
  parseAsync parseBoolean parseJson parser parserAsync partial partialAsync partialCheck
  partialCheckAsync pick picklist pipe pipeAsync promise rawCheck rawCheckAsync rawTransform
  rawTransformAsync readonly record recordAsync reduceItems regex required requiredAsync
  returns returnsAsync rfcEmail safeInteger safeParse safeParseAsync safeParser
  safeParserAsync set setAsync setGlobalConfig setGlobalMessage setSchemaMessage
  setSpecificMessage size slug someItem sortItems startsWith strictObject strictObjectAsync
  strictTuple strictTupleAsync string stringifyJson summarize symbol title toBigint toBoolean
  toCamelCase toDate toKebabCase toLowerCase toMaxValue toMinValue toNumber toPascalCase
  toSnakeCase toString toUpperCase transform transformAsync trim trimEnd trimStart tuple
  tupleAsync tupleWithRest tupleWithRestAsync ulid undefined undefined_ undefinedable
  undefinedableAsync union unionAsync unknown unwrap url uuid value values variant
  variantAsync void void_ words
`
  .trim()
  .split(/\s+/u);

test("the catalog's v has valibot 1.4.2's members, which the update guard's deny list was reviewed against", () => {
  expect(VALIBOT_1_4_2).toHaveLength(311);
  expect(Object.keys(v)).toEqual(VALIBOT_1_4_2);
});
