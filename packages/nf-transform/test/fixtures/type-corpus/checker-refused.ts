// Admitted by normalization but refused by the checker (the acceptance-path type authority). Each line
// names the checker diagnostic it refuses with. Type nodes
// represent these forms, so lowering keeps them (S04); forms lowering cannot represent are refused
// and listed in `type-corpus.test.ts`.
export type RenamedSignaturePattern = ({ a: b }: { a: number }) => void; // TS2842
export type ImplicitAnyMember = { a; m() }; // TS7008, TS7010
export type UniqueSymbolAlias = unique symbol; // TS1335
export type ReadonlyNonArray = readonly string; // TS1354
export type UntypedSignatureParameter = (a) => void; // TS7006
