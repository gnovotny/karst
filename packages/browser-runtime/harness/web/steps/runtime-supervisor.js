/** The browser runtime supervisor for product journeys. */
export async function runtimeSupervisor() {
  return new (await import("../supervisor.js")).RuntimeSupervisor();
}
