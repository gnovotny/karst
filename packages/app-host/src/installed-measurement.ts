import { channel } from "node:diagnostics_channel";

export const INSTALLED_MEASUREMENT_CHANNEL_NAME = "karst.installed.measurement.v1";

const installedMeasurementChannel = channel(INSTALLED_MEASUREMENT_CHANNEL_NAME);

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
