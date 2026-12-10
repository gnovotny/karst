declare const interpreterInstanceIdBrand: unique symbol;

/** Fresh host-minted identity of one live interpreter instance. */
export type InterpreterInstanceId = string & { readonly [interpreterInstanceIdBrand]: true };
