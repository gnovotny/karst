// What a host launch and the pages take from the service thread's environment. With auth enabled,
// better-auth's own names stay out even when this thread's `process.env` still holds them: a
// lifecycle on a Worker thread, whose `process.env` copy `openProjectAuth` never stripped.
import { PassThrough } from "node:stream";
import type { LaunchInput, LaunchedProcess, ProcessLauncher } from "@karst/os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROJECT_SERVICE_HOST_CHILD_LAUNCH_NAMES } from "@karst/app-host/project-service-child-channels";
import {
  launchEnvironmentsOf,
  launchProjectServiceHostChild,
} from "../src/local-process-lifecycle.js";
import {
  appliedHostEnvironment,
  hostChildEnvironment,
  planEnvironmentApply,
  type AppliedHostEnvironmentV1,
  type EnvironmentApplyPlanV1,
} from "../src/project-env.js";

const LIBRARY_NAMES = {
  BETTER_AUTH_SECRET: "ambient-secret",
  BETTER_AUTH_URL: "http://evil.example",
  BETTER_AUTH_TRUSTED_ORIGINS: "http://evil.example",
  NEXT_PUBLIC_BETTER_AUTH_URL: "http://evil.example",
  PUBLIC_BETTER_AUTH_URL: "http://evil.example",
  NUXT_PUBLIC_BETTER_AUTH_URL: "http://evil.example",
  NUXT_PUBLIC_AUTH_URL: "http://evil.example",
  BASE_URL: "http://evil.example",
};
const OTHER_NAMES = { KARST_TEST_AMBIENT: "kept", PUBLIC_KARST_TEST_AMBIENT: "kept" };

let previous: Record<string, string | undefined> = {};
beforeEach(() => {
  const ambient = { ...LIBRARY_NAMES, ...OTHER_NAMES };
  previous = Object.fromEntries(Object.keys(ambient).map((name) => [name, process.env[name]]));
  Object.assign(process.env, ambient);
});
afterEach(() => {
  for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

/** The environment `launchProjectServiceHostChild` hands its launcher. */
async function childEnvironment(
  authEnabled: boolean,
  projectEnvironment: Readonly<Record<string, string>>,
  managedDatabase = false,
) {
  const { inherited, publicEnvironment } = await launchEnvironmentsOf(
    authEnabled,
    projectEnvironment,
  );
  let launched: LaunchInput | undefined;
  const launcher: ProcessLauncher = {
    launch(input) {
      launched = input;
      return {
        readable: () => new PassThrough(),
        writable: () => new PassThrough(),
      } as unknown as LaunchedProcess;
    },
    signal: () => false,
  };
  launchProjectServiceHostChild(launcher, {
    childEntryPath: "/child.js",
    projectPackageRoot: "/project/node_modules",
    runtimeOnlyPackages: [],
    inheritedEnvironment: inherited,
    projectEnvironment,
    payloadPath: "/payload.json",
    pidPath: "/pid",
    token: "token",
    manifestDigest: "digest",
    versionId: "version",
    generation: 1,
    ...(managedDatabase
      ? {
          database: {} as NonNullable<
            Parameters<typeof launchProjectServiceHostChild>[1]["database"]
          >,
        }
      : {}),
  });
  return { environment: launched!.env!, publicEnvironment, inherited };
}

/** A launched environment without the names the launch sets last: what an apply can change. */
function withoutLaunchNames(environment: Readonly<Record<string, string | undefined>>) {
  return Object.fromEntries(
    Object.entries(environment).filter(
      ([name]) => !(PROJECT_SERVICE_HOST_CHILD_LAUNCH_NAMES as readonly string[]).includes(name),
    ),
  );
}

/** A host child's process environment and `.env` name list, changed as the host applies a plan. */
function applyPlan(
  process: Record<string, string | undefined>,
  plan: Extract<EnvironmentApplyPlanV1, { kind: "apply" }>,
): void {
  for (const [name, value] of plan.changes) {
    if (value === null) delete process[name];
    else process[name] = value;
  }
  process.KARST_PROJECT_ENVIRONMENT_NAMES = JSON.stringify(plan.names);
}

describe("host launch environment", () => {
  it("with auth enabled, leaves better-auth's names out of the child and the pages though process.env holds them", async () => {
    const { environment, publicEnvironment } = await childEnvironment(true, { APP_KEY: "a" });
    for (const name of Object.keys(LIBRARY_NAMES)) {
      expect(environment).not.toHaveProperty(name);
      expect(publicEnvironment).not.toHaveProperty(name);
    }
    expect(environment).toMatchObject({ ...OTHER_NAMES, APP_KEY: "a" });
    expect(publicEnvironment).toMatchObject({ PUBLIC_KARST_TEST_AMBIENT: "kept" });
    // The launch filtered its copy; this thread's environment is untouched.
    expect(process.env.BETTER_AUTH_SECRET).toBe("ambient-secret");
  });

  it("with auth enabled, a project .env value of one of those names still reaches the child and the pages", async () => {
    const project = { BETTER_AUTH_SECRET: "from-env", PUBLIC_BETTER_AUTH_URL: "http://from-env" };
    const { environment, publicEnvironment } = await childEnvironment(true, project);
    expect(environment).toMatchObject(project);
    expect(environment).not.toHaveProperty("BETTER_AUTH_URL");
    expect(publicEnvironment).toMatchObject({
      PUBLIC_KARST_TEST_AMBIENT: "kept",
      PUBLIC_BETTER_AUTH_URL: "http://from-env",
    });
  });

  it("leaves the host's photo search key out of the child, unless the project .env has one", async () => {
    vi.stubEnv("UNSPLASH_ACCESS_KEY", "host-key");
    try {
      for (const authEnabled of [false, true]) {
        const { environment, publicEnvironment, inherited } = await childEnvironment(
          authEnabled,
          {},
        );
        for (const held of [environment, publicEnvironment, inherited])
          expect(held).not.toHaveProperty("UNSPLASH_ACCESS_KEY");
        const own = await childEnvironment(authEnabled, { UNSPLASH_ACCESS_KEY: "project-key" });
        expect(own.environment.UNSPLASH_ACCESS_KEY).toBe("project-key");
      }
      expect(process.env.UNSPLASH_ACCESS_KEY).toBe("host-key");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("with auth disabled, passes this thread's environment on", async () => {
    const { environment, publicEnvironment } = await childEnvironment(false, {});
    expect(environment).toMatchObject({ ...LIBRARY_NAMES, ...OTHER_NAMES });
    expect(publicEnvironment).toMatchObject({
      PUBLIC_BETTER_AUTH_URL: "http://evil.example",
      PUBLIC_KARST_TEST_AMBIENT: "kept",
    });
  });
});

describe("environment apply to a live host child", () => {
  const VALUE_1 = "sk_test_value_1";
  const VALUE_2 = "sk_test_value_2";

  it("gives the child what a fresh launch on the saved file gives, by the launch's own rule", async () => {
    for (const [authEnabled, managedDatabase] of [
      [false, false],
      [true, false],
      [false, true],
    ] as const) {
      const before = {
        APP_KEY: VALUE_1,
        PUBLIC_SITE: "one",
        GONE: "x",
        PGHOST: "db",
        KARST_PROJECT_PACKAGE_ROOT: "/from-env",
      };
      const after = {
        APP_KEY: VALUE_2,
        PUBLIC_SITE: "one",
        ADDED: "y",
        PGHOST: "db",
        // A name this process's environment also holds: the file's value wins, then its removal
        // falls back to the inherited one.
        PUBLIC_KARST_TEST_AMBIENT: "from-file",
      };
      const launched = await childEnvironment(authEnabled, before, managedDatabase);
      const fresh = await childEnvironment(authEnabled, after, managedDatabase);
      // The launch's environment is the shared rule's, then the launch's own three names.
      const held = hostChildEnvironment({
        inherited: launched.inherited,
        projectEnvironment: before,
        managedDatabase,
      });
      expect(withoutLaunchNames(launched.environment)).toEqual(held.effective);
      expect(launched.environment.KARST_PROJECT_PACKAGE_ROOT).toBe("/project/node_modules");
      expect(Object.hasOwn(held.effective, "PGHOST")).toBe(!managedDatabase);
      const target = hostChildEnvironment({
        inherited: fresh.inherited,
        projectEnvironment: after,
        managedDatabase,
      });
      const plan = planEnvironmentApply(held, target);
      if (plan.kind !== "apply") throw new Error(`expected an apply, got ${plan.kind}`);
      expect(Object.fromEntries(plan.changes)).toEqual({
        APP_KEY: VALUE_2,
        GONE: null,
        ADDED: "y",
        PUBLIC_KARST_TEST_AMBIENT: "from-file",
      });
      const child = { ...launched.environment };
      applyPlan(child, plan);
      expect(child).toEqual(fresh.environment);
      // Back again: the removed file name falls back to the inherited value.
      const back = planEnvironmentApply(appliedHostEnvironment(held, target, plan, true), held);
      if (back.kind !== "apply") throw new Error(`expected an apply, got ${back.kind}`);
      expect(Object.fromEntries(back.changes)).toMatchObject({ PUBLIC_KARST_TEST_AMBIENT: "kept" });
      applyPlan(child, back);
      expect(child).toEqual(launched.environment);
    }
  });

  it("sends nothing for an unchanged environment, and nothing for a name only a restart applies", () => {
    const held = hostChildEnvironment({
      inherited: { PATH: "/bin" },
      projectEnvironment: { APP_KEY: VALUE_1 },
      managedDatabase: false,
    });
    const target = (projectEnvironment: Readonly<Record<string, string>>) =>
      hostChildEnvironment({
        inherited: { PATH: "/bin" },
        projectEnvironment,
        managedDatabase: false,
      });
    expect(planEnvironmentApply(held, target({ APP_KEY: VALUE_1 }))).toEqual({ kind: "unchanged" });
    for (const name of ["KARST_AUTH_SMTP_PASSWORD", "NODE_OPTIONS", "TZ", "https_proxy"]) {
      // Added, changed and removed: each is a change of the name.
      const withName = target({ APP_KEY: VALUE_2, [name]: VALUE_1 });
      expect(planEnvironmentApply(held, withName)).toEqual({ kind: "restart-required" });
      expect(planEnvironmentApply(withName, target({ APP_KEY: VALUE_2, [name]: VALUE_2 }))).toEqual(
        {
          kind: "restart-required",
        },
      );
      expect(planEnvironmentApply(withName, target({ APP_KEY: VALUE_2 }))).toEqual({
        kind: "restart-required",
      });
    }
    // `NODE_ENV` applies.
    expect(
      planEnvironmentApply(held, target({ APP_KEY: VALUE_1, NODE_ENV: "test" })),
    ).toMatchObject({ kind: "apply", changes: [["NODE_ENV", "test"]] });
  });

  it("applies a change of the .env name list alone", () => {
    // The shell holds the same value: adding the name to `.env` moves no effective value, but
    // interpreted code reads only the names the file lists.
    const inherited = { APP_KEY: VALUE_1 };
    const held = hostChildEnvironment({
      inherited,
      projectEnvironment: {},
      managedDatabase: false,
    });
    const target = hostChildEnvironment({
      inherited,
      projectEnvironment: { APP_KEY: VALUE_1 },
      managedDatabase: false,
    });
    expect(target.effective).toEqual(held.effective);
    expect(planEnvironmentApply(held, target)).toEqual({
      kind: "apply",
      changes: [],
      names: ["APP_KEY"],
    });
  });

  it("after a failed apply, sends its names again until one applies, whatever the next save holds", () => {
    const environment = (projectEnvironment: Readonly<Record<string, string>>) =>
      hostChildEnvironment({ inherited: {}, projectEnvironment, managedDatabase: false });
    const launch = environment({ APP_KEY: VALUE_1, OTHER: "a" });
    const failedTarget = environment({ APP_KEY: VALUE_2, OTHER: "a", ADDED: "b" });
    const failedPlan = planEnvironmentApply(launch, failedTarget);
    if (failedPlan.kind !== "apply") throw new Error("expected an apply");
    // The host answered `failed`: its process may hold the old or the sent value of each sent name.
    for (const reached of [false, true]) {
      const child: Record<string, string | undefined> = { ...launch.effective };
      if (reached) applyPlan(child, failedPlan);
      let held: AppliedHostEnvironmentV1 = appliedHostEnvironment(
        launch,
        failedTarget,
        failedPlan,
        false,
      );
      expect(held).toEqual({ ...launch, unsettled: ["APP_KEY", "ADDED"] });
      // The same file saved again: no value moved against the launch's, yet the apply is sent.
      // A save that goes back to the launch's values, and one that moves an unrelated name.
      for (const next of [failedTarget, launch, environment({ APP_KEY: VALUE_1, OTHER: "c" })]) {
        const retry = planEnvironmentApply(held, next);
        if (retry.kind !== "apply") throw new Error("expected an apply after a failed one");
        expect(retry.changes.map(([name]) => name)).toEqual(
          expect.arrayContaining(["APP_KEY", "ADDED"]),
        );
        const corrected = { ...child };
        applyPlan(corrected, retry);
        expect(withoutLaunchNames(corrected)).toEqual(next.effective);
        // A second failure keeps every sent name unsettled; a success settles the child.
        expect(appliedHostEnvironment(held, next, retry, false).unsettled).toEqual(
          expect.arrayContaining(["APP_KEY", "ADDED"]),
        );
        const settled = appliedHostEnvironment(held, next, retry, true);
        expect(settled).toEqual(next);
        expect(planEnvironmentApply(settled, next)).toEqual({ kind: "unchanged" });
      }
      // A failed apply that sent no name (a name-list change alone) is still sent again.
      const namesOnly = { ...launch, names: ["OTHER", "APP_KEY"] };
      const namesPlan = planEnvironmentApply(launch, namesOnly);
      if (namesPlan.kind !== "apply") throw new Error("expected an apply");
      held = appliedHostEnvironment(launch, namesOnly, namesPlan, false);
      expect(held.unsettled).toEqual([]);
      expect(planEnvironmentApply(held, launch)).toEqual({
        kind: "apply",
        changes: [],
        names: launch.names,
      });
    }
  });
});
