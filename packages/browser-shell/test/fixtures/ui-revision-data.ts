import { hashCanonicalId } from "@karst/crypto";
import { admitUiPlanV1, uiPlanPartsV1, clientDataUrl, copyNativeSolidDataOperationsEntryV1, nativeSolidDataOperationsPiecesV1 } from "@karst/atlas";
import { ProjectClientDataHttpError } from "../../src/project-browser-transport";

/** Real digest-addressed files behind a UI revision fixture's transport. */
export function createUiRevisionDataFixture() {
  const files = new Map<string, Uint8Array>();
  const add = (bytes: Uint8Array): string => {
    const id = hashCanonicalId("b3:", bytes);
    files.set(clientDataUrl(id), bytes);
    return id;
  };
  const json = (value: unknown): string => add(new TextEncoder().encode(JSON.stringify(value)));
  return {
    files,
    encode(value: Record<string, unknown>, nativeBytes: Uint8Array): Uint8Array {
      const { uiPlan, signalPlan, nativeBytes: _nativeBytes, ...rest } = value;
      const nativeDataDigest = add(copyNativeSolidDataOperationsEntryV1(nativeBytes));
      for (const piece of nativeSolidDataOperationsPiecesV1(nativeBytes)) add(piece.bytes);
      const plan = uiPlanPartsV1(admitUiPlanV1(uiPlan));
      for (const piece of [plan.index, ...plan.rows]) add(piece.bytes);
      return new TextEncoder().encode(JSON.stringify({ ...rest, nativeDataDigest,
        uiPlanDataDigest: plan.index.id, signalPlanDigest: json(signalPlan) }));
    },
    async read(ref: Readonly<{ url: string; hash: string }>): Promise<Uint8Array> {
      const bytes = files.get(ref.url);
      if (bytes === undefined) throw new ProjectClientDataHttpError(404);
      return bytes.slice();
    },
  };
}
