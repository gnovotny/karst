import { execFileSync } from "node:child_process";

const CONTAINER = "karst-shared-test-postgres";
const IMAGE = "postgres:16-alpine";
const LABEL = "dev.karst.test-postgres";
const LABEL_VALUE = "v1";

function docker(args: readonly string[], options: { readonly quiet?: boolean } = {}): string {
  return execFileSync("docker", args, {
    encoding: "utf8",
    stdio: options.quiet === true ? ["ignore", "pipe", "pipe"] : ["ignore", "pipe", "inherit"],
  }).trim();
}

function inspect(format: string): string | undefined {
  try {
    return docker(["inspect", "--format", format, CONTAINER], { quiet: true });
  } catch {
    return undefined;
  }
}

async function waitForHealthy(): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const status = inspect("{{.State.Health.Status}}");
    if (status === "healthy") return;
    if (status === undefined) {
      throw new Error("shared test PostgreSQL container disappeared during startup");
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("shared test PostgreSQL container did not become healthy within 60 seconds");
}

function validateContainer(): void {
  const image = inspect("{{.Config.Image}}");
  const label = inspect(`{{index .Config.Labels ${JSON.stringify(LABEL)}}}`);
  const hostIp = inspect('{{(index (index .HostConfig.PortBindings "5432/tcp") 0).HostIp}}');
  const configuredPort = inspect(
    '{{(index (index .HostConfig.PortBindings "5432/tcp") 0).HostPort}}',
  );
  const environment = JSON.parse(inspect("{{json .Config.Env}}") ?? "null") as unknown;
  const expectedEnvironment = [
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "POSTGRES_USER=karst",
    "POSTGRES_DB=karst",
  ];
  if (
    image !== IMAGE ||
    label !== LABEL_VALUE ||
    hostIp !== "127.0.0.1" ||
    configuredPort !== "" ||
    !Array.isArray(environment) ||
    expectedEnvironment.some((entry) => !environment.includes(entry))
  ) {
    throw new Error(
      `refusing existing ${CONTAINER}: its image, ownership label, loopback port, or database configuration differs`,
    );
  }
}

async function ensureDockerPostgres(): Promise<void> {
  if (inspect("{{.Id}}") === undefined) {
    try {
      docker(
        [
          "run",
          "--detach",
          "--name",
          CONTAINER,
          "--label",
          `${LABEL}=${LABEL_VALUE}`,
          "--health-cmd",
          "pg_isready -U karst -d karst",
          "--health-interval",
          "1s",
          "--health-timeout",
          "3s",
          "--health-retries",
          "60",
          "--env",
          "POSTGRES_HOST_AUTH_METHOD=trust",
          "--env",
          "POSTGRES_USER=karst",
          "--env",
          "POSTGRES_DB=karst",
          "--publish",
          "127.0.0.1::5432",
          IMAGE,
        ],
        { quiet: true },
      );
    } catch (error) {
      // Concurrent workers use the stable container name as the creation lock. A losing caller
      // accepts only the exact image and label created by the winner.
      if (inspect("{{.Id}}") === undefined) throw error;
    }
  }
  validateContainer();
  if (inspect("{{.State.Running}}") !== "true") {
    docker(["start", CONTAINER], { quiet: true });
  }
  await waitForHealthy();
  const port = inspect('{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}');
  if (port === undefined || !/^\d+$/u.test(port)) {
    throw new Error("shared test PostgreSQL container has no loopback host port");
  }
  for (const name of Object.keys(process.env)) {
    if (name.startsWith("PG")) delete process.env[name];
  }
  Object.assign(process.env, {
    PGHOST: "127.0.0.1",
    PGPORT: port,
    PGUSER: "karst",
    PGDATABASE: "karst",
  });
}

let setup: Promise<void> | undefined;

/** Lazily provide the one PostgreSQL server shared by ordinary database-backed tests. */
export function ensureSharedTestPostgres(): Promise<void> {
  if (setup === undefined) {
    setup = ensureDockerPostgres();
  }
  return setup;
}
