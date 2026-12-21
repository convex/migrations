import { makeFunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { defineTestApp } from "convex-test";
import {
  Migrations,
  runToCompletion,
  verifyRetiredMigrations,
  type MigrationFunctionReference,
} from "@convex-dev/migrations";
import { components } from "./_generated/api.js";
import component from "../../src/test.js";
import schema from "./schema.js";

const retiredTombstones = ["fns:retiredStep"] as const;

const migrationsWithRetired = new Migrations(components.migrations, {
  schema,
  retired: retiredTombstones,
});

const migrationsWithPrefix = new Migrations(components.migrations, {
  schema,
  migrationsLocationPrefix: "fns:",
  retired: ["retiredStep"],
});

const activeStep = migrationsWithRetired.define({
  table: "myTable",
  batchSize: 2,
  migrateOne: (_ctx, doc) => {
    if (doc.optionalField === undefined) {
      return { optionalField: "migrated" };
    }
  },
});

const retiredStep = migrationsWithRetired.define({
  table: "myTable",
  migrateOne: () => ({ optionalField: "should-never-run" }),
});

const failingStep = migrationsWithRetired.define({
  table: "myTable",
  migrateOne: () => {
    throw new Error("boom in staging");
  },
});

const runnerRetiredStep = migrationsWithRetired.define({
  table: "myTable",
  migrateOne: () => ({ optionalField: "runner-retired" }),
});

const runGeneric = migrationsWithRetired.runner();
const runGenericPrefixed = migrationsWithPrefix.runner();
const runEmptySteadyState = migrationsWithRetired.runner([]);

const mutableSeries: MigrationFunctionReference[] = [];
const runEmptySnapshotted = migrationsWithRetired.runner(mutableSeries);

const testApp = defineTestApp({ schema }).defineModules({
  fns: {
    activeStep,
    retiredStep,
    failingStep,
    runnerRetiredStep,
    runGeneric,
    runGenericPrefixed,
    runEmptySteadyState,
    runEmptySnapshotted,
  },
});

const { internal, createTest } = testApp;

// Mutating the array after runner() registration must not sneak in a retired step.
mutableSeries.push(internal.fns.retiredStep);

const runWithRunnerRetired = migrationsWithRetired.runner(
  [internal.fns.activeStep],
  { retired: ["fns:runnerRetiredStep"] },
);

const runnerTestApp = defineTestApp({ schema }).defineModules({
  fns: {
    activeStep,
    retiredStep,
    runnerRetiredStep,
    runWithRunnerRetired,
  },
});

function createRegisteredTest() {
  const t = createTest();
  component.register(t);
  return t;
}

describe("retired migration tombstones integration", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("refuses direct, batch, and next invocations of a retired defined migration", async () => {
    const t = createRegisteredTest();
    const docId = await t.run((ctx) =>
      ctx.db.insert("myTable", { requiredField: "a", unionField: "1" }),
    );

    // Direct CLI/dashboard-style invocation
    await expect(t.mutation(internal.fns.retiredStep, {})).rejects.toThrow(
      /Cannot run retired migration name: "fns:retiredStep"/,
    );

    // Even cursor: "" early-warning branch must not bypass retired enforcement
    await expect(
      t.mutation(internal.fns.retiredStep, { cursor: "" }),
    ).rejects.toThrow(/Cannot run retired migration name: "fns:retiredStep"/);

    // Batch execution path (oneBatchOnly: true)
    await expect(
      t.mutation(internal.fns.retiredStep, {
        oneBatchOnly: true,
        cursor: null,
        dryRun: false,
      }),
    ).rejects.toThrow(/Cannot run retired migration name: "fns:retiredStep"/);

    // Passing retired name in `next` of an active migration refuses before running activeStep
    await expect(
      t.mutation(internal.fns.activeStep, { next: ["fns:retiredStep"] }),
    ).rejects.toThrow(/Cannot run retired migration name: "fns:retiredStep"/);

    const doc = await t.run((ctx) => ctx.db.get("myTable", docId));
    expect(doc?.optionalField).toBeUndefined();
  });

  test("refuses runOne and runSerially when any migration is retired", async () => {
    const t = createRegisteredTest();
    const docId = await t.run((ctx) =>
      ctx.db.insert("myTable", { requiredField: "a", unionField: "1" }),
    );

    await expect(
      t.run((ctx) =>
        migrationsWithRetired.runOne(ctx, internal.fns.retiredStep),
      ),
    ).rejects.toThrow(/Cannot run retired migration name: "fns:retiredStep"/);

    await expect(
      t.run((ctx) =>
        migrationsWithRetired.runSerially(ctx, [
          internal.fns.activeStep,
          internal.fns.retiredStep,
        ]),
      ),
    ).rejects.toThrow(/Cannot run retired migration name: "fns:retiredStep"/);

    // Neither migration ran
    const doc = await t.run((ctx) => ctx.db.get("myTable", docId));
    expect(doc?.optionalField).toBeUndefined();
    const [activeStatus] = await t.run((ctx) =>
      migrationsWithRetired.getStatus(ctx, {
        migrations: [internal.fns.activeStep],
      }),
    );
    expect(activeStatus.state).toBe("unknown");
  });

  test("refuses retired names in generic runner (canonical, prefixed, and next)", async () => {
    const t = createRegisteredTest();
    const docId = await t.run((ctx) =>
      ctx.db.insert("myTable", { requiredField: "a", unionField: "1" }),
    );

    await expect(
      t.mutation(internal.fns.runGeneric, { fn: "fns:retiredStep" }),
    ).rejects.toThrow(/Cannot run retired migration name: "fns:retiredStep"/);

    await expect(
      t.mutation(internal.fns.runGenericPrefixed, { fn: "retiredStep" }),
    ).rejects.toThrow(/Cannot run retired migration name: "fns:retiredStep"/);

    await expect(
      t.mutation(internal.fns.runGeneric, {
        fn: "fns:activeStep",
        next: ["fns:retiredStep"],
      }),
    ).rejects.toThrow(/Cannot run retired migration name: "fns:retiredStep"/);

    const doc = await t.run((ctx) => ctx.db.get("myTable", docId));
    expect(doc?.optionalField).toBeUndefined();
  });

  test("enforces runner-scoped retired tombstones on args.next at runtime", async () => {
    const t = runnerTestApp.createTest();
    component.register(t);
    const docId = await t.run((ctx) =>
      ctx.db.insert("myTable", { requiredField: "a", unionField: "1" }),
    );

    await expect(
      t.mutation(runnerTestApp.internal.fns.runWithRunnerRetired, {
        next: ["fns:runnerRetiredStep"],
      }),
    ).rejects.toThrow(
      /Cannot run retired migration name: "fns:runnerRetiredStep"/,
    );

    const doc = await t.run((ctx) => ctx.db.get("myTable", docId));
    expect(doc?.optionalField).toBeUndefined();
  });

  test("runToCompletion fails closed on retired migrations", async () => {
    const t = createRegisteredTest();
    const docId = await t.run((ctx) =>
      ctx.db.insert("myTable", { requiredField: "a", unionField: "1" }),
    );

    // Caught via opts.retired before invoking component
    await expect(
      t.run((ctx) =>
        runToCompletion(ctx, components.migrations, internal.fns.retiredStep, {
          retired: retiredTombstones,
        }),
      ),
    ).rejects.toThrow(/Cannot run retired migration name: "fns:retiredStep"/);

    // Also caught inside define() handler even when opts.retired is omitted
    await expect(
      t.run((ctx) =>
        runToCompletion(ctx, components.migrations, internal.fns.retiredStep),
      ),
    ).rejects.toThrow(/Cannot run retired migration name: "fns:retiredStep"/);

    const doc = await t.run((ctx) => ctx.db.get("myTable", docId));
    expect(doc?.optionalField).toBeUndefined();
  });

  test("empty runner([]) and runSerially([]) behave cleanly as no-ops in zero steady state", async () => {
    const t = createRegisteredTest();

    expect(await t.mutation(internal.fns.runEmptySteadyState, {})).toEqual({
      Status: "No active migrations to run.",
    });
    expect(
      await t.mutation(internal.fns.runEmptySteadyState, {
        reset: true,
        dryRun: true,
      }),
    ).toEqual({
      Status: "No active migrations to run.",
    });

    // Mutating the original series array after registration still no-ops cleanly.
    expect(await t.mutation(internal.fns.runEmptySnapshotted, {})).toEqual({
      Status: "No active migrations to run.",
    });

    // Passing fn or next to an empty series runner fails closed.
    await expect(
      t.mutation(internal.fns.runEmptySteadyState, { fn: "fns:activeStep" }),
    ).rejects.toThrow(
      /Cannot specify fn or next on an empty migration series runner; call migrations\.runner\(\) without arguments for a generic runner\./,
    );
    await expect(
      t.mutation(internal.fns.runEmptySteadyState, { fn: "" }),
    ).rejects.toThrow(
      /Cannot specify fn or next on an empty migration series runner; call migrations\.runner\(\) without arguments for a generic runner\./,
    );
    await expect(
      t.mutation(internal.fns.runEmptySteadyState, { fn: "fns:retiredStep" }),
    ).rejects.toThrow(/Cannot run retired migration name: "fns:retiredStep"/);
    await expect(
      t.mutation(internal.fns.runEmptySteadyState, {
        next: ["fns:retiredStep"],
      }),
    ).rejects.toThrow(/Cannot run retired migration name: "fns:retiredStep"/);
    await expect(
      t.mutation(internal.fns.runEmptySteadyState, {
        next: ["fns:activeStep"],
      }),
    ).rejects.toThrow(
      /Cannot specify fn or next on an empty migration series runner; call migrations\.runner\(\) without arguments for a generic runner\./,
    );

    // runSerially([]) is a clean no-op.
    await t.run(async (ctx) => {
      const serialResult = await migrationsWithRetired.runSerially(ctx, []);
      expect(serialResult).toBeUndefined();
    });

    // Empty next array on empty runner([]) is also a clean no-op.
    expect(
      await t.mutation(internal.fns.runEmptySteadyState, { next: [] }),
    ).toEqual({
      Status: "No active migrations to run.",
    });

    // getStatus still allows inspecting historical status of retired migration names.
    const [retiredStatus] = await t.run((ctx) =>
      migrationsWithRetired.getStatus(ctx, {
        migrations: ["fns:retiredStep"],
      }),
    );
    expect(retiredStatus.name).toBe("fns:retiredStep");
    expect(retiredStatus.state).toBe("unknown");
  });

  test("verifyRetiredMigrations evaluates real multi-deployment getStatus outputs", async () => {
    const prod = createRegisteredTest();
    const staging = createRegisteredTest();

    for (const env of [prod, staging]) {
      await env.run(async (ctx) => {
        for (let i = 0; i < 3; i++) {
          await ctx.db.insert("myTable", {
            requiredField: `row-${i}`,
            unionField: "ok",
          });
        }
      });
    }

    // Complete activeStep on prod only.
    await prod.run((ctx) =>
      runToCompletion(ctx, components.migrations, internal.fns.activeStep),
    );

    const getStatuses = async (env: ReturnType<typeof createRegisteredTest>) =>
      env.run((ctx) =>
        migrationsWithRetired.getStatus(ctx, {
          migrations: [internal.fns.activeStep, internal.fns.failingStep],
        }),
      );

    // Staging hasn't run activeStep yet -> blocked.
    const beforeStaging = verifyRetiredMigrations([internal.fns.activeStep], {
      prod: await getStatuses(prod),
      staging: await getStatuses(staging),
    });
    expect(beforeStaging).toEqual({
      ok: false,
      ready: [],
      blocked: [
        {
          name: "fns:activeStep",
          reasons: ['staging: migration is not done (state: "unknown")'],
        },
      ],
    });

    // Start activeStep on staging for one batch (in progress) -> still blocked.
    await staging.run((ctx) =>
      migrationsWithRetired.runOne(ctx, internal.fns.activeStep, {
        batchSize: 1,
      }),
    );
    const whileInProgress = verifyRetiredMigrations([internal.fns.activeStep], {
      prod: await getStatuses(prod),
      staging: await getStatuses(staging),
    });
    expect(whileInProgress).toEqual({
      ok: false,
      ready: [],
      blocked: [
        {
          name: "fns:activeStep",
          reasons: ['staging: migration is not done (state: "inProgress")'],
        },
      ],
    });

    // Finish activeStep on staging, and run failingStep (which fails) on staging.
    await staging.finishAllScheduledFunctions(vi.runAllTimers);
    await prod.run((ctx) =>
      migrationsWithRetired.runOne(ctx, internal.fns.failingStep),
    );
    await staging.run((ctx) =>
      migrationsWithRetired.runOne(ctx, internal.fns.failingStep),
    );

    const finalVerdict = verifyRetiredMigrations(
      [internal.fns.activeStep, internal.fns.failingStep],
      {
        prod: await getStatuses(prod),
        staging: await getStatuses(staging),
      },
    );
    expect(finalVerdict).toEqual({
      ok: false,
      ready: ["fns:activeStep"],
      blocked: [
        {
          name: "fns:failingStep",
          reasons: [
            'prod: migration is not done (state: "failed")',
            'prod: migration reported error ("boom in staging")',
            'staging: migration is not done (state: "failed")',
            'staging: migration reported error ("boom in staging")',
          ],
        },
      ],
    });

    // Checking only activeStep now passes cleanly across both deployments.
    const readyOnly = verifyRetiredMigrations([internal.fns.activeStep], {
      prod: await getStatuses(prod),
      staging: await getStatuses(staging),
    });
    expect(readyOnly).toEqual({
      ok: true,
      ready: ["fns:activeStep"],
      blocked: [],
    });
  });

  test("refuses retired names even when a prior completed row already exists in component state", async () => {
    const t = createRegisteredTest();

    // Simulate a migration that completed in the past before being retired.
    const preRetirementMigrations = new Migrations(components.migrations, {
      schema,
    });
    await t.run((ctx) =>
      preRetirementMigrations.runOne(ctx, internal.fns.activeStep),
    );
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const [before] = await t.run((ctx) =>
      preRetirementMigrations.getStatus(ctx, {
        migrations: [internal.fns.activeStep],
      }),
    );
    expect(before.isDone).toBe(true);
    expect(before.state).toBe("success");

    // Once retired, attempting to re-run it must fail closed instead of
    // silently skipping due to the existing `isDone: true` row.
    const afterRetirement = new Migrations(components.migrations, {
      schema,
      retired: ["fns:activeStep"],
    });
    await expect(
      t.run((ctx) => afterRetirement.runOne(ctx, internal.fns.activeStep)),
    ).rejects.toThrow(/Cannot run retired migration name: "fns:activeStep"/);
    await expect(
      t.run((ctx) =>
        afterRetirement.runSerially(ctx, [internal.fns.activeStep]),
      ),
    ).rejects.toThrow(/Cannot run retired migration name: "fns:activeStep"/);
    await expect(
      t.run((ctx) =>
        runToCompletion(ctx, components.migrations, internal.fns.activeStep, {
          retired: ["fns:activeStep"],
        }),
      ),
    ).rejects.toThrow(/Cannot run retired migration name: "fns:activeStep"/);
  });

  test("preserves explicit empty args.next on generic and single-migration runners", async () => {
    const runSingle = migrationsWithRetired.runner(internal.fns.activeStep);
    const singleRunnerApp = defineTestApp({ schema }).defineModules({
      fns: {
        activeStep,
        runGeneric,
        runSingle,
      },
    });

    const tWithEmptyNext = singleRunnerApp.createTest();
    component.register(tWithEmptyNext);
    await tWithEmptyNext.run(async (ctx) => {
      for (let i = 0; i < 3; i++) {
        await ctx.db.insert("myTable", {
          requiredField: `row-${i}`,
          unionField: "ok",
        });
      }
    });
    await tWithEmptyNext.mutation(singleRunnerApp.internal.fns.runGeneric, {
      fn: "fns:activeStep",
      batchSize: 1,
      next: [],
    });
    const [genericEmptyNextStatus] = await tWithEmptyNext.run((ctx) =>
      migrationsWithRetired.getStatus(ctx, {
        migrations: [singleRunnerApp.internal.fns.activeStep],
      }),
    );
    expect(genericEmptyNextStatus.state).toBe("inProgress");
    expect(genericEmptyNextStatus.next).toEqual([]);

    const tSingleEmptyNext = singleRunnerApp.createTest();
    component.register(tSingleEmptyNext);
    await tSingleEmptyNext.run(async (ctx) => {
      for (let i = 0; i < 3; i++) {
        await ctx.db.insert("myTable", {
          requiredField: `row-${i}`,
          unionField: "ok",
        });
      }
    });
    await tSingleEmptyNext.mutation(singleRunnerApp.internal.fns.runSingle, {
      batchSize: 1,
      next: [],
    });
    const [singleEmptyNextStatus] = await tSingleEmptyNext.run((ctx) =>
      migrationsWithRetired.getStatus(ctx, {
        migrations: [singleRunnerApp.internal.fns.activeStep],
      }),
    );
    expect(singleEmptyNextStatus.state).toBe("inProgress");
    expect(singleEmptyNextStatus.next).toEqual([]);

    const tNoNext = singleRunnerApp.createTest();
    component.register(tNoNext);
    await tNoNext.run(async (ctx) => {
      for (let i = 0; i < 3; i++) {
        await ctx.db.insert("myTable", {
          requiredField: `row-${i}`,
          unionField: "ok",
        });
      }
    });
    await tNoNext.mutation(singleRunnerApp.internal.fns.runSingle, {
      batchSize: 1,
    });
    const [noNextStatus] = await tNoNext.run((ctx) =>
      migrationsWithRetired.getStatus(ctx, {
        migrations: [singleRunnerApp.internal.fns.activeStep],
      }),
    );
    expect(noNextStatus.state).toBe("inProgress");
    expect(noNextStatus.next).toBeUndefined();
  });

  test.each([
    {
      label: "retired with :default suffix",
      retired: ["migrations/retiredDefault:default", "topLevelRetired:default"],
    },
    {
      label: "retired with canonical module path",
      retired: ["migrations/retiredDefault", "topLevelRetired"],
    },
  ])(
    "enforces default-export retirement across all entrypoints ($label)",
    async ({ retired }) => {
      const migrationsForDefaults = new Migrations(components.migrations, {
        schema,
        retired,
      });

      const retiredDefaultFn = migrationsForDefaults.define({
        table: "myTable",
        migrateOne: () => ({ optionalField: "should-never-run" }),
      });
      const topLevelRetiredFn = migrationsForDefaults.define({
        table: "myTable",
        migrateOne: () => ({ optionalField: "should-never-run" }),
      });
      const activeDefaultFn = migrationsForDefaults.define({
        table: "myTable",
        migrateOne: () => ({ optionalField: "active-default-migrated" }),
      });
      const runDefaultsGeneric = migrationsForDefaults.runner();

      const defaultApp = defineTestApp({ schema }).defineModules({
        "migrations/retiredDefault": { default: retiredDefaultFn },
        "migrations/activeDefault": { default: activeDefaultFn },
        topLevelRetired: { default: topLevelRetiredFn },
        runners: { runDefaultsGeneric },
      });

      const nestedCanonicalRef = makeFunctionReference<"mutation", any, any>(
        "migrations/retiredDefault",
      ) as unknown as MigrationFunctionReference;
      const nestedSuffixRef = makeFunctionReference<"mutation", any, any>(
        "migrations/retiredDefault:default",
      ) as unknown as MigrationFunctionReference;
      const activeDefaultCanonicalRef = makeFunctionReference<
        "mutation",
        any,
        any
      >("migrations/activeDefault") as unknown as MigrationFunctionReference;
      const activeDefaultSuffixRef = makeFunctionReference<
        "mutation",
        any,
        any
      >(
        "migrations/activeDefault:default",
      ) as unknown as MigrationFunctionReference;
      const topLevelRef = defaultApp.internal.topLevelRetired.default;
      const topLevelSuffixRef = makeFunctionReference<"mutation", any, any>(
        "topLevelRetired:default",
      ) as unknown as MigrationFunctionReference;

      // Eager runner registration fails closed for both ref shapes.
      expect(() => migrationsForDefaults.runner(nestedCanonicalRef)).toThrow(
        /Cannot register retired migration name: "migrations\/retiredDefault"/,
      );
      expect(() => migrationsForDefaults.runner(nestedSuffixRef)).toThrow(
        /Cannot register retired migration name: "migrations\/retiredDefault"/,
      );
      expect(() => migrationsForDefaults.runner([nestedCanonicalRef])).toThrow(
        /Cannot register retired migration name: "migrations\/retiredDefault"/,
      );
      expect(() => migrationsForDefaults.runner(topLevelRef)).toThrow(
        /Cannot register retired migration name: "topLevelRetired"/,
      );

      const t = defaultApp.createTest();
      component.register(t);
      const docId = await t.run((ctx) =>
        ctx.db.insert("myTable", { requiredField: "a", unionField: "ok" }),
      );

      // Direct define() calls (with and without :default, and oneBatchOnly).
      for (const ref of [nestedCanonicalRef, nestedSuffixRef]) {
        await expect(t.mutation(ref, {})).rejects.toThrow(
          /Cannot run retired migration name: "migrations\/retiredDefault"/,
        );
        await expect(
          t.mutation(ref, { oneBatchOnly: true, cursor: null, dryRun: false }),
        ).rejects.toThrow(
          /Cannot run retired migration name: "migrations\/retiredDefault"/,
        );
        await expect(
          t.run((ctx) => migrationsForDefaults.runOne(ctx, ref)),
        ).rejects.toThrow(
          /Cannot run retired migration name: "migrations\/retiredDefault"/,
        );
        await expect(
          t.run((ctx) =>
            migrationsForDefaults.runSerially(ctx, [
              activeDefaultCanonicalRef,
              ref,
            ]),
          ),
        ).rejects.toThrow(
          /Cannot run retired migration name: "migrations\/retiredDefault"/,
        );
        await expect(
          t.run((ctx) =>
            runToCompletion(ctx, components.migrations, ref, { retired }),
          ),
        ).rejects.toThrow(
          /Cannot run retired migration name: "migrations\/retiredDefault"/,
        );
        await expect(
          t.run((ctx) => runToCompletion(ctx, components.migrations, ref)),
        ).rejects.toThrow(
          /Cannot run retired migration name: "migrations\/retiredDefault"/,
        );
      }

      // Top-level default export blocked for both ref shapes.
      for (const ref of [topLevelRef, topLevelSuffixRef]) {
        await expect(t.mutation(ref, {})).rejects.toThrow(
          /Cannot run retired migration name: "topLevelRetired"/,
        );
        await expect(
          t.run((ctx) => migrationsForDefaults.runOne(ctx, ref)),
        ).rejects.toThrow(
          /Cannot run retired migration name: "topLevelRetired"/,
        );
      }

      // Generic runner blocks both canonical and :default strings in fn and next.
      for (const fnArg of [
        "migrations/retiredDefault",
        "migrations/retiredDefault:default",
      ]) {
        await expect(
          t.mutation(defaultApp.internal.runners.runDefaultsGeneric, {
            fn: fnArg,
          }),
        ).rejects.toThrow(
          /Cannot run retired migration name: "migrations\/retiredDefault"/,
        );
        await expect(
          t.mutation(defaultApp.internal.runners.runDefaultsGeneric, {
            fn: "migrations/activeDefault",
            next: [fnArg],
          }),
        ).rejects.toThrow(
          /Cannot run retired migration name: "migrations\/retiredDefault"/,
        );
      }

      // Nothing ran on the document.
      const beforeActive = await t.run((ctx) => ctx.db.get("myTable", docId));
      expect(beforeActive?.optionalField).toBeUndefined();

      // Active default-export migration still runs and verifies cleanly across deployments.
      const staging = defaultApp.createTest();
      component.register(staging);
      await staging.run((ctx) =>
        ctx.db.insert("myTable", { requiredField: "b", unionField: "ok" }),
      );

      await t.run((ctx) =>
        runToCompletion(ctx, components.migrations, activeDefaultCanonicalRef),
      );
      await staging.run((ctx) =>
        runToCompletion(ctx, components.migrations, activeDefaultCanonicalRef),
      );

      const prodStatuses = await t.run((ctx) =>
        migrationsForDefaults.getStatus(ctx, {
          migrations: [activeDefaultCanonicalRef],
        }),
      );
      const stagingStatuses = await staging.run((ctx) =>
        migrationsForDefaults.getStatus(ctx, {
          migrations: [activeDefaultCanonicalRef],
        }),
      );

      expect(prodStatuses[0]?.name).toBe("migrations/activeDefault");
      expect(
        verifyRetiredMigrations([activeDefaultCanonicalRef], {
          prod: prodStatuses,
          staging: stagingStatuses,
        }),
      ).toEqual({
        ok: true,
        ready: ["migrations/activeDefault"],
        blocked: [],
      });
      expect(
        verifyRetiredMigrations([activeDefaultSuffixRef], {
          prod: prodStatuses,
          staging: stagingStatuses,
        }),
      ).toEqual({
        ok: true,
        ready: ["migrations/activeDefault"],
        blocked: [],
      });
    },
  );
});
