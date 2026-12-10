import { channel } from "node:diagnostics_channel";

export const INSTALLED_MEASUREMENT_CHANNEL_NAME = "karst.installed.measurement.v1";

export interface InstalledMeasurementEventV1 {
  readonly kind: string;
  readonly [name: string]: unknown;
}

const installedMeasurementChannel = channel(INSTALLED_MEASUREMENT_CHANNEL_NAME);

/** Start optional timing without reading the clock when exact-installed observation is absent. */
export function installedMeasurementStartNs(): bigint | undefined {
  return installedMeasurementChannel.hasSubscribers ? process.hrtime.bigint() : undefined;
}

/** Package-private exact-installed observation; absent subscribers incur only this branch. */
export function publishInstalledMeasurement(create: () => InstalledMeasurementEventV1): void {
  if (!installedMeasurementChannel.hasSubscribers) return;
  const event = create();
  installedMeasurementChannel.publish(
    Object.freeze({
      ...event,
      revision: 1,
      observedAtNs: process.hrtime.bigint().toString(),
      publisherProcessId: process.pid,
    }),
  );
}

/** Edit latency attribution. */
export function publishEditStage(phase: string): void {
  publishInstalledMeasurement(() => ({ kind: "edit-stage", phase }));
}
