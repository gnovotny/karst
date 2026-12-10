/**
 * Browser globals admitted only inside compiled client handlers.
 *
 * These names are not interpreter stdlib and must never exempt memo/effect
 * capture refusals. The source, project service, and wire gates share this roster so an
 * async handler cannot normalize and then fail later during derivation or
 * re-admission.
 */
export const COMPILED_HANDLER_GLOBAL_IDENT_NAMES: ReadonlySet<string> = new Set(["Promise"]);
