import type { HelmSessionOptions } from "../../src/helm-session.js";

/**
 * Authoring's run and viewer-claim table as Helm reaches it, over a test's model of the runner:
 * `programRun` is the program's claimed run, and `cancel` runs when Stop finds one. A viewer's
 * claim is refused with the claimed run's id, as `ProgramGeneration.beginTurn` refuses it, and
 * decided when it reaches authoring: after `holdClaims`, once its release is called.
 */
export function programRunPorts(
  programRun: (programId: string) => string | null,
  cancel?: (programId: string) => Promise<void>,
) {
  const claims = new Map<string, string>();
  let held: Promise<void> | undefined;
  let waiting = 0;
  const programTurns: NonNullable<HelmSessionOptions["programTurns"]> = {
    async begin(programId, claimId) {
      if (held !== undefined) {
        waiting += 1;
        await held;
        waiting -= 1;
      }
      const run = programRun(programId);
      if (run !== null) return run;
      claims.set(claimId, programId);
      return null;
    },
    end(_programId, claimId) {
      claims.delete(claimId);
    },
  };
  const programRunCancel: NonNullable<HelmSessionOptions["programRunCancel"]> = async (
    programId,
  ) => {
    if (programRun(programId) === null) return false;
    await cancel?.(programId);
    return true;
  };
  return {
    programTurns,
    programRunCancel,
    /** How many viewers' claims hold the program now. */
    viewerClaims: (programId: string) =>
      [...claims.values()].filter((owner) => owner === programId).length,
    /** How many claims wait on `holdClaims`. */
    claimsWaiting: () => waiting,
    /** Claims sent from now on are decided once the returned release is called. */
    holdClaims(): () => void {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      held = gate;
      return () => {
        if (held === gate) held = undefined;
        release();
      };
    },
  };
}
