import { onSettled } from "solid-js";
import { createContext, createRoot, getContext, getOwner, setContext } from "solid-js/signals";

type RecoveryAttempt = { failed: boolean; readonly parent: RecoveryAttempt | null };
const recoveryAttempt = createContext<RecoveryAttempt | null>(null);

/** A fresh failed-fragment render succeeds only when its content settles without a fallback. */
export function probeHydrationRecovery<T>(read: () => T, recovered: () => void): T {
  return createRoot(() => {
    const attempt: RecoveryAttempt = { failed: false, parent: getContext(recoveryAttempt) };
    setContext(recoveryAttempt, attempt);
    const content = read();
    onSettled(() => {
      if (!attempt.failed) recovered();
    });
    return content;
  });
}

/** Containment keeps the UI alive, but cannot confirm this fragment or an enclosing retry. */
export function failHydrationRecovery(): void {
  if (getOwner() === null) return;
  for (let attempt = getContext(recoveryAttempt); attempt !== null; attempt = attempt.parent) {
    attempt.failed = true;
  }
}
