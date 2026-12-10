// `internalBinding('config')` — compile-time feature flags the bundled lib reads. `hasIntl` is
// Node's (V8 has Intl); it makes `internal/util/inspect` measure string width through `./icu`,
// which matches ICU on emoji, flags, CJK and combining marks where Node's no-Intl table does not;
// text-presentation pictographs and some newer wide ranges still differ. No inspector.

export default {
  hasIntl: true,
  hasInspector: false,
};
