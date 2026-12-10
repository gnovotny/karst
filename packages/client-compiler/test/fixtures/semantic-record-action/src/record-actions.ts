import type { ProjectRow } from "./schema";

/** A record action is captured when its confirmation opens. */
export type ConfirmedRecordAction = {
  readonly label: string;
  readonly capture: (row: ProjectRow) => {
    readonly recordLabel: string;
    invoke(): Promise<void>;
  };
};
