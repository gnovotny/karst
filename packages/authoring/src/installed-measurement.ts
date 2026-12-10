import { channel } from "node:diagnostics_channel";

const installedMeasurementChannel = channel("karst.installed.measurement.v1");

/** Start optional timing without reading the clock when exact-installed observation is absent. */
export function installedMeasurementStartNs(): bigint | undefined {
  return installedMeasurementChannel.hasSubscribers ? process.hrtime.bigint() : undefined;
}

/** Package-private exact-installed observation; absent subscribers incur only this branch. */
export function publishInstalledMeasurement(
  create: () => Readonly<{ readonly kind: string; readonly [name: string]: unknown }>,
): void {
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
