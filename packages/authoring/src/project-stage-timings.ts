import { workSpan } from "@karst/crypto/work";

/**
 * Local wall-clock spans. Callers choose disjoint stages; nested diagnostics stay separate. With
 * `observed`, each closed stage is also reported to the work sink as `<observed>.<stage>`.
 */
export function projectStageTimings<Stage extends string>(
  now: () => number = () => performance.now(),
  observed?: string,
) {
  const durations: Partial<Record<Stage, number>> = {};
  const active = new Map<Stage, number>();
  const start = (stage: Stage): (() => void) => {
    active.set(stage, now());
    return () => {
      const began = active.get(stage);
      if (began === undefined) return;
      const elapsed = now() - began;
      durations[stage] = (durations[stage] ?? 0) + elapsed;
      if (observed !== undefined) workSpan(`${observed}.${stage}`, elapsed);
      active.delete(stage);
    };
  };
  return {
    start,
    async measure<T>(stage: Stage, operation: () => Promise<T>): Promise<T> {
      const stop = start(stage);
      try {
        return await operation();
      } finally {
        stop();
      }
    },
    snapshot(): Readonly<Partial<Record<Stage, number>>> {
      const snapshot = { ...durations };
      const ended = now();
      for (const [stage, began] of active) snapshot[stage] = (snapshot[stage] ?? 0) + ended - began;
      return Object.freeze(snapshot);
    },
  };
}
