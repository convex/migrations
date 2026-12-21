import { anyApi, makeFunctionReference } from "convex/server";
import { describe, expect, expectTypeOf, test } from "vitest";
import type { ComponentApi } from "../component/_generated/component.js";
import type { MigrationStatus } from "../shared.js";
import {
  assertNoRetiredMigrationReused,
  type BlockedMigration,
  type MigrationFunctionReference,
  Migrations,
  type RetirementVerificationResult,
  validateRetiredMigrations,
  verifyRetiredMigrations,
} from "./index.js";

const dummyComponent = {} as ComponentApi;

function makeRef(name: string): MigrationFunctionReference {
  return makeFunctionReference<"mutation", any, any>(
    name,
  ) as unknown as MigrationFunctionReference;
}

function makeStatus(
  overrides: Partial<MigrationStatus> & { name: string },
): MigrationStatus {
  return {
    processed: 10,
    isDone: true,
    state: "success",
    latestStart: 1000,
    latestEnd: 2000,
    cursor: null,
    ...overrides,
  };
}

describe("validateRetiredMigrations", () => {
  test("accepts empty list and valid canonical Convex function names", () => {
    expect(validateRetiredMigrations([])).toEqual([]);
    const validated = validateRetiredMigrations([
      "migrations:setDefaultValue",
      "migrations/foo:bar",
      "ops/db/migrations:backfill_v2",
      "my-dir/my_file:$step1",
      "v1.0/migrations:run",
      "migrations/legacy:default",
      "migrations/canonicalDefault",
      "v1.0/defaultMigration",
      "topLevelDefault",
      "topLevelWithSuffix:default",
      "migrations:default",
    ]);
    expect(validated).toEqual([
      "migrations:setDefaultValue",
      "migrations/foo:bar",
      "ops/db/migrations:backfill_v2",
      "my-dir/my_file:$step1",
      "v1.0/migrations:run",
      "migrations/legacy",
      "migrations/canonicalDefault",
      "v1.0/defaultMigration",
      "topLevelDefault",
      "topLevelWithSuffix",
      "migrations",
    ]);
    // Idempotent on its own canonical output.
    expect(validateRetiredMigrations(validated)).toEqual(validated);
  });

  test("expands shorthand names when migrationsLocationPrefix is provided", () => {
    expect(
      validateRetiredMigrations(
        [
          "oldMigration",
          "default",
          "other/file:legacyStep",
          "migrations/defaultOnly",
          "migrations/withSuffix:default",
          "topLevel:default",
        ],
        {
          migrationsLocationPrefix: "migrations:",
        },
      ),
    ).toEqual([
      "migrations:oldMigration",
      "migrations",
      "other/file:legacyStep",
      "migrations/defaultOnly",
      "migrations/withSuffix",
      "topLevel",
    ]);

    expect(
      validateRetiredMigrations(
        ["foo", "migrations/bar", "migrations/baz:default", "other/file:step"],
        {
          migrationsLocationPrefix: "migrations/",
        },
      ),
    ).toEqual([
      "migrations/foo",
      "migrations/bar",
      "migrations/baz",
      "other/file:step",
    ]);
  });

  test.each([
    ["empty string", ""],
    ["whitespace only", "   "],
    ["leading space", " migrations:foo"],
    ["trailing space", "migrations:foo "],
    ["embedded space", "migrations:my migration"],
    ["embedded tab", "migrations:\tfoo"],
    ["dot property path", "internal.migrations.foo"],
    ["api dot property path", "api.migrations.foo"],
    ["dotted file segment without export", "migrations/foo.bar"],
    ["dotted file segment with export", "migrations/foo.bar:baz"],
    ["empty module path", ":foo"],
    ["empty module path with default", ":default"],
    ["empty export name", "migrations:"],
    ["only colon", ":"],
    ["multiple colons", "migrations:foo:bar"],
    ["multiple colons with default", "migrations/foo:bar:default"],
    ["leading slash with export", "/migrations:foo"],
    ["leading slash default export", "/migrations/foo"],
    ["trailing slash with export", "migrations/:foo"],
    ["trailing slash without export", "migrations/"],
    ["trailing slash with default", "migrations/:default"],
    ["double slash with export", "migrations//foo:bar"],
    ["double slash default export", "migrations//foo"],
    ["single dot", "."],
    ["double dot", ".."],
    ["dot segment", "./migrations:foo"],
    ["dot segment default export", "./migrations"],
    ["parent segment", "../migrations:foo"],
    ["parent segment default export", "../migrations"],
    ["nested dot segment", "migrations/./foo:bar"],
    ["nested parent segment", "migrations/../foo:bar"],
    ["nested parent segment default export", "migrations/../foo"],
    ["leading dot segment", ".hidden:foo"],
    ["leading dot default export", ".hidden"],
    ["ts extension", "migrations.ts:foo"],
    ["ts extension default export", "migrations.ts"],
    ["ts extension explicit default", "migrations.ts:default"],
    ["nested js extension", "migrations/foo.js:bar"],
    ["nested js extension default export", "migrations/foo.js"],
    ["nested js extension explicit default", "migrations/foo.js:default"],
    ["mts extension", "migrations.mts:foo"],
    ["tsx extension", "migrations.tsx:foo"],
    ["numeric-start export", "migrations:123bad"],
    ["hyphenated export", "migrations:foo-bar"],
    ["dotted export", "migrations:foo.bar"],
    ["backslash in module path", "migrations\\foo"],
    ["query char in module path", "migrations/foo?bar"],
  ])("rejects malformed name (%s): %s", (_label, badName) => {
    expect(() => validateRetiredMigrations([badName])).toThrow(
      /Invalid retired migration/,
    );
  });

  test("rejects invalid migrationsLocationPrefix values", () => {
    expect(() =>
      validateRetiredMigrations(["oldMigration"], {
        migrationsLocationPrefix: "migrations",
      }),
    ).toThrow(/Invalid migrationsLocationPrefix/);
    expect(() =>
      validateRetiredMigrations(["oldMigration"], {
        migrationsLocationPrefix: "ops/migrations",
      }),
    ).toThrow(/Invalid migrationsLocationPrefix/);
    expect(() =>
      validateRetiredMigrations([], {
        migrationsLocationPrefix: " migrations:",
      }),
    ).toThrow(/Invalid migrationsLocationPrefix/);
    expect(() =>
      validateRetiredMigrations([], {
        migrationsLocationPrefix: 123 as unknown as string,
      }),
    ).toThrow(/Invalid migrationsLocationPrefix/);
  });

  test("rejects duplicate entries (exact, default-canonicalized, and prefix-normalized)", () => {
    expect(() =>
      validateRetiredMigrations(["migrations:foo", "migrations:foo"]),
    ).toThrow(/Duplicate retired migration tombstone "migrations:foo"/);

    expect(() =>
      validateRetiredMigrations(["migrations/foo", "migrations/foo:default"]),
    ).toThrow(/Duplicate retired migration tombstone "migrations\/foo"/);

    expect(() =>
      validateRetiredMigrations(["migrations/foo:default", "migrations/foo"]),
    ).toThrow(/Duplicate retired migration tombstone "migrations\/foo"/);

    expect(() => validateRetiredMigrations(["foo", "foo:default"])).toThrow(
      /Duplicate retired migration tombstone "foo"/,
    );

    expect(() =>
      validateRetiredMigrations(["foo", "migrations:foo"], {
        migrationsLocationPrefix: "migrations:",
      }),
    ).toThrow(/Duplicate retired migration tombstone "migrations:foo"/);

    expect(() =>
      validateRetiredMigrations(["default", "migrations:default"], {
        migrationsLocationPrefix: "migrations:",
      }),
    ).toThrow(/Duplicate retired migration tombstone "migrations"/);

    expect(() =>
      validateRetiredMigrations(["foo", "migrations/foo:default"], {
        migrationsLocationPrefix: "migrations/",
      }),
    ).toThrow(/Duplicate retired migration tombstone "migrations\/foo"/);
  });

  test("rejects non-array and non-string runtime inputs", () => {
    expect(() =>
      validateRetiredMigrations("migrations:foo" as unknown as string[]),
    ).toThrow(/expected an array/);
    expect(() => validateRetiredMigrations([123 as unknown as string])).toThrow(
      /expected a string/,
    );
  });
});

describe("Migrations constructor and runner eager retired checks", () => {
  test("validates retired tombstones eagerly in constructor and freezes snapshot", () => {
    const input = ["migrations:oldOne"];
    const migrations = new Migrations(dummyComponent, { retired: input });
    expect(migrations.retired).toEqual(["migrations:oldOne"]);
    expect(Object.isFrozen(migrations.retired)).toBe(true);

    // Mutating caller array must not alter internal snapshot.
    input.push("migrations:injected");
    expect(migrations.retired).toEqual(["migrations:oldOne"]);

    expect(() => new Migrations(dummyComponent, { retired: [""] })).toThrow(
      /Invalid retired migration/,
    );
    expect(
      () =>
        new Migrations(dummyComponent, {
          retired: ["migrations:dup", "migrations:dup"],
        }),
    ).toThrow(/Duplicate retired migration/);
    expect(
      () =>
        new Migrations(dummyComponent, {
          retired: null as unknown as string[],
        }),
    ).toThrow(/expected an array/);
  });

  test("applies migrationsLocationPrefix to constructor retired list", () => {
    const migrations = new Migrations(dummyComponent, {
      migrationsLocationPrefix: "ops/migrations:",
      retired: ["step1"],
    });
    expect(migrations.retired).toEqual(["ops/migrations:step1"]);
  });

  test("runner refuses registering retired migration (single or series)", () => {
    const migrations = new Migrations(dummyComponent, {
      retired: ["migrations:retiredOne", "migrations/sub:retiredTwo"],
    });

    expect(() => migrations.runner(makeRef("migrations:retiredOne"))).toThrow(
      /Cannot register retired migration name: "migrations:retiredOne"/,
    );

    expect(() =>
      migrations.runner([
        makeRef("migrations:activeOne"),
        makeRef("migrations/sub:retiredTwo"),
      ]),
    ).toThrow(
      /Cannot register retired migration name: "migrations\/sub:retiredTwo"/,
    );

    // Disjoint active series and empty steady-state series both register cleanly.
    expect(() =>
      migrations.runner([makeRef("migrations:activeOne")]),
    ).not.toThrow();
    expect(() => migrations.runner([])).not.toThrow();
  });

  test("runner validates and merges runner-scoped retired tombstones", () => {
    const migrations = new Migrations(dummyComponent, {
      retired: ["migrations:fromConstructor"],
    });

    // Runner-scoped retired catches collision.
    expect(() =>
      migrations.runner([makeRef("migrations:fromRunner")], {
        retired: ["migrations:fromRunner"],
      }),
    ).toThrow(
      /Cannot register retired migration name: "migrations:fromRunner"/,
    );

    // Constructor retired still enforced when runner adds more tombstones.
    expect(() =>
      migrations.runner([makeRef("migrations:fromConstructor")], {
        retired: ["migrations:fromRunner"],
      }),
    ).toThrow(
      /Cannot register retired migration name: "migrations:fromConstructor"/,
    );

    // Overlap between constructor and runner retired lists is allowed.
    expect(() =>
      migrations.runner([makeRef("migrations:active")], {
        retired: ["migrations:fromConstructor", "migrations:fromRunner"],
      }),
    ).not.toThrow();

    // Duplicates or malformed names within runner retired list fail closed.
    expect(() =>
      migrations.runner([], {
        retired: ["migrations:dup", "migrations:dup"],
      }),
    ).toThrow(/Duplicate retired migration/);
    expect(() =>
      migrations.runner([], {
        retired: ["migrations:"],
      }),
    ).toThrow(/Invalid retired migration/);
  });

  test("runner refuses registering default-export retired migrations regardless of :default suffix", () => {
    const retiredByCanonical = new Migrations(dummyComponent, {
      retired: ["migrations/foo", "topLevel"],
    });
    const retiredByExplicitDefault = new Migrations(dummyComponent, {
      retired: ["migrations/foo:default", "topLevel:default"],
    });

    expect(retiredByCanonical.retired).toEqual(["migrations/foo", "topLevel"]);
    expect(retiredByExplicitDefault.retired).toEqual([
      "migrations/foo",
      "topLevel",
    ]);

    const nestedDefaultRefs: MigrationFunctionReference[] = [
      makeRef("migrations/foo"),
      makeRef("migrations/foo:default"),
      anyApi.migrations.foo.default as unknown as MigrationFunctionReference,
    ];
    const topLevelDefaultRefs: MigrationFunctionReference[] = [
      makeRef("topLevel"),
      makeRef("topLevel:default"),
      anyApi.topLevel.default as unknown as MigrationFunctionReference,
    ];

    for (const instance of [retiredByCanonical, retiredByExplicitDefault]) {
      for (const ref of nestedDefaultRefs) {
        expect(() => instance.runner(ref)).toThrow(
          /Cannot register retired migration name: "migrations\/foo"/,
        );
        expect(() => instance.runner([ref])).toThrow(
          /Cannot register retired migration name: "migrations\/foo"/,
        );
      }
      for (const ref of topLevelDefaultRefs) {
        expect(() => instance.runner(ref)).toThrow(
          /Cannot register retired migration name: "topLevel"/,
        );
        expect(() => instance.runner([ref])).toThrow(
          /Cannot register retired migration name: "topLevel"/,
        );
      }
    }

    // Runner-scoped default-export tombstones also canonicalize both ways.
    const base = new Migrations(dummyComponent);
    for (const ref of nestedDefaultRefs) {
      expect(() =>
        base.runner([ref], { retired: ["migrations/foo:default"] }),
      ).toThrow(/Cannot register retired migration name: "migrations\/foo"/);
      expect(() => base.runner([ref], { retired: ["migrations/foo"] })).toThrow(
        /Cannot register retired migration name: "migrations\/foo"/,
      );
    }
  });
});

describe("assertNoRetiredMigrationReused", () => {
  test("passes when active migrations and retired tombstones are disjoint", () => {
    expect(() =>
      assertNoRetiredMigrationReused(
        ["migrations:activeA", makeRef("migrations:activeB")],
        ["migrations:retiredA", "migrations/old:step1"],
      ),
    ).not.toThrow();

    expect(() =>
      assertNoRetiredMigrationReused([], ["migrations:retiredA"]),
    ).not.toThrow();

    expect(() =>
      assertNoRetiredMigrationReused(["activeA"], ["retiredA"], {
        migrationsLocationPrefix: "migrations:",
      }),
    ).not.toThrow();
  });

  test("throws when any active name or FunctionReference matches a retired tombstone", () => {
    expect(() =>
      assertNoRetiredMigrationReused(
        ["migrations:active", "migrations:retiredOne"],
        ["migrations:retiredOne"],
      ),
    ).toThrow(
      /Cannot register retired migration name: "migrations:retiredOne"/,
    );

    expect(() =>
      assertNoRetiredMigrationReused(
        [makeRef("migrations:retiredRef")],
        ["migrations:retiredRef"],
      ),
    ).toThrow(
      /Cannot register retired migration name: "migrations:retiredRef"/,
    );

    expect(() =>
      assertNoRetiredMigrationReused(
        ["retiredShort"],
        ["migrations:retiredShort"],
        { migrationsLocationPrefix: "migrations:" },
      ),
    ).toThrow(
      /Cannot register retired migration name: "migrations:retiredShort"/,
    );
  });

  test("catches default-export collisions regardless of :default suffix or FunctionReference form", () => {
    const defaultRefs = [
      makeRef("migrations/foo"),
      makeRef("migrations/foo:default"),
      anyApi.migrations.foo.default as unknown as MigrationFunctionReference,
      "migrations/foo",
      "migrations/foo:default",
    ] as const;

    for (const active of defaultRefs) {
      expect(() =>
        assertNoRetiredMigrationReused([active], ["migrations/foo"]),
      ).toThrow(/Cannot register retired migration name: "migrations\/foo"/);
      expect(() =>
        assertNoRetiredMigrationReused([active], ["migrations/foo:default"]),
      ).toThrow(/Cannot register retired migration name: "migrations\/foo"/);
    }

    const topLevelRefs = [
      makeRef("topLevel"),
      makeRef("topLevel:default"),
      anyApi.topLevel.default as unknown as MigrationFunctionReference,
    ] as const;
    for (const active of topLevelRefs) {
      expect(() =>
        assertNoRetiredMigrationReused([active], ["topLevel"]),
      ).toThrow(/Cannot register retired migration name: "topLevel"/);
      expect(() =>
        assertNoRetiredMigrationReused([active], ["topLevel:default"]),
      ).toThrow(/Cannot register retired migration name: "topLevel"/);
    }

    // Directory prefix shorthand collides with default-export FunctionReference.
    expect(() =>
      assertNoRetiredMigrationReused(
        [
          anyApi.migrations.foo
            .default as unknown as MigrationFunctionReference,
        ],
        ["foo"],
        { migrationsLocationPrefix: "migrations/" },
      ),
    ).toThrow(/Cannot register retired migration name: "migrations\/foo"/);

    // Disjoint default-export active and retired lists pass cleanly.
    expect(() =>
      assertNoRetiredMigrationReused(
        [
          anyApi.migrations.activeDefault
            .default as unknown as MigrationFunctionReference,
        ],
        ["migrations/retiredDefault:default"],
      ),
    ).not.toThrow();
  });

  test("reports all unique collisions in first-seen order", () => {
    expect(() =>
      assertNoRetiredMigrationReused(
        [
          "migrations:retiredB",
          "migrations:active",
          "migrations:retiredA",
          "migrations:retiredB",
        ],
        ["migrations:retiredA", "migrations:retiredB"],
      ),
    ).toThrow(
      /Cannot register retired migration names: "migrations:retiredB", "migrations:retiredA"/,
    );
  });

  test("fails closed on invalid retired list even when active list is empty", () => {
    expect(() => assertNoRetiredMigrationReused([], [""])).toThrow(
      /Invalid retired migration/,
    );
    expect(() =>
      assertNoRetiredMigrationReused([], ["migrations:dup", "migrations:dup"]),
    ).toThrow(/Duplicate retired migration/);
  });

  test("fails closed on malformed active names or non-array inputs", () => {
    expect(() =>
      assertNoRetiredMigrationReused([" migrations:a "], ["migrations:b"]),
    ).toThrow(/Invalid active migration/);
    expect(() =>
      assertNoRetiredMigrationReused(["migrations:"], ["migrations:b"]),
    ).toThrow(/Invalid active migration/);
    expect(() =>
      assertNoRetiredMigrationReused(
        ["internal.migrations.a"],
        ["migrations:b"],
      ),
    ).toThrow(/Invalid active migration/);
    expect(() =>
      assertNoRetiredMigrationReused("migrations:a" as unknown as string[], [
        "migrations:b",
      ]),
    ).toThrow(/Invalid active migrations list/);
  });
});

describe("verifyRetiredMigrations", () => {
  test("returns ok=true when all candidates succeeded cleanly on every deployment", () => {
    const result = verifyRetiredMigrations(
      ["migrations:first", makeRef("migrations/sub:second")],
      {
        prod: [
          makeStatus({ name: "migrations:first" }),
          makeStatus({ name: "migrations/sub:second" }),
        ],
        staging: [
          makeStatus({ name: "migrations:first" }),
          makeStatus({
            name: "migrations/sub:second",
            error: undefined,
          }),
        ],
      },
    );

    expect(result).toEqual({
      ok: true,
      ready: ["migrations:first", "migrations/sub:second"],
      blocked: [],
    });
  });

  test("treats JSON-null error as absent when isDone=true and state=success", () => {
    const result = verifyRetiredMigrations(["migrations:done"], {
      prod: [
        makeStatus({
          name: "migrations:done",
          error: null as unknown as undefined,
        }),
      ],
    });
    expect(result).toEqual({
      ok: true,
      ready: ["migrations:done"],
      blocked: [],
    });
  });

  test("returns partial readiness when one candidate is ready and another is blocked", () => {
    const result = verifyRetiredMigrations(
      ["migrations:readyOne", "migrations:missingOnStaging"],
      {
        prod: [
          makeStatus({ name: "migrations:readyOne" }),
          makeStatus({ name: "migrations:missingOnStaging" }),
        ],
        staging: [makeStatus({ name: "migrations:readyOne" })],
      },
    );

    expect(result.ok).toBe(false);
    expect(result.ready).toEqual(["migrations:readyOne"]);
    expect(result.blocked).toEqual([
      {
        name: "migrations:missingOnStaging",
        reasons: ["staging: missing from status snapshot"],
      },
    ]);
  });

  test("blocks candidates that are not done across all non-success states", () => {
    const result = verifyRetiredMigrations(
      [
        "migrations:running",
        "migrations:failed",
        "migrations:canceled",
        "migrations:neverRan",
      ],
      {
        prod: [
          makeStatus({
            name: "migrations:running",
            isDone: false,
            state: "inProgress",
          }),
          makeStatus({
            name: "migrations:failed",
            isDone: false,
            state: "failed",
            error: "timeout",
          }),
          makeStatus({
            name: "migrations:canceled",
            isDone: false,
            state: "canceled",
          }),
          makeStatus({
            name: "migrations:neverRan",
            isDone: false,
            state: "unknown",
            processed: 0,
            latestStart: 0,
          }),
        ],
      },
    );

    expect(result.ok).toBe(false);
    expect(result.ready).toEqual([]);
    expect(result.blocked).toEqual([
      {
        name: "migrations:running",
        reasons: ['prod: migration is not done (state: "inProgress")'],
      },
      {
        name: "migrations:failed",
        reasons: [
          'prod: migration is not done (state: "failed")',
          'prod: migration reported error ("timeout")',
        ],
      },
      {
        name: "migrations:canceled",
        reasons: ['prod: migration is not done (state: "canceled")'],
      },
      {
        name: "migrations:neverRan",
        reasons: ['prod: migration is not done (state: "unknown")'],
      },
    ]);
  });

  test("blocks when isDone=true but state is not success or error is present", () => {
    const result = verifyRetiredMigrations(
      ["migrations:badState", "migrations:withError", "migrations:emptyError"],
      {
        prod: [
          makeStatus({
            name: "migrations:badState",
            isDone: true,
            state: "failed",
          }),
          makeStatus({
            name: "migrations:withError",
            isDone: true,
            state: "success",
            error: "stale failure",
          }),
          makeStatus({
            name: "migrations:emptyError",
            isDone: true,
            state: "success",
            error: "",
          }),
        ],
      },
    );

    expect(result.ok).toBe(false);
    expect(result.ready).toEqual([]);
    expect(result.blocked).toEqual([
      {
        name: "migrations:badState",
        reasons: ['prod: expected state "success", got "failed"'],
      },
      {
        name: "migrations:withError",
        reasons: ['prod: migration reported error ("stale failure")'],
      },
      {
        name: "migrations:emptyError",
        reasons: ['prod: migration reported error ("")'],
      },
    ]);
  });

  test("blocks duplicate and contradictory status rows for the same migration", () => {
    const result = verifyRetiredMigrations(
      ["migrations:dupDone", "migrations:contradictory"],
      {
        prod: [
          makeStatus({ name: "migrations:dupDone" }),
          makeStatus({ name: "migrations:dupDone" }),
          makeStatus({ name: "migrations:contradictory", isDone: true }),
          makeStatus({
            name: "migrations:contradictory",
            isDone: false,
            state: "failed",
            error: "boom",
          }),
        ],
      },
    );

    expect(result.ok).toBe(false);
    expect(result.ready).toEqual([]);
    expect(result.blocked).toEqual([
      {
        name: "migrations:dupDone",
        reasons: ["prod: found 2 duplicate status entries"],
      },
      {
        name: "migrations:contradictory",
        reasons: ["prod: found 2 contradictory status entries"],
      },
    ]);
  });

  test("reports issues across every failing deployment without short-circuiting", () => {
    const result = verifyRetiredMigrations(["migrations:step1"], {
      prod: [],
      staging: [
        makeStatus({
          name: "migrations:step1",
          isDone: false,
          state: "inProgress",
        }),
      ],
      dev: [makeStatus({ name: "migrations:step1" })],
    });

    expect(result.ok).toBe(false);
    expect(result.blocked).toEqual([
      {
        name: "migrations:step1",
        reasons: [
          "prod: missing from status snapshot",
          'staging: migration is not done (state: "inProgress")',
        ],
      },
    ]);
  });

  test("supports migrationsLocationPrefix for shorthand candidates", () => {
    const result = verifyRetiredMigrations(
      ["oldStep"],
      {
        prod: [makeStatus({ name: "migrations:oldStep" })],
      },
      { migrationsLocationPrefix: "migrations:" },
    );

    expect(result).toEqual({
      ok: true,
      ready: ["migrations:oldStep"],
      blocked: [],
    });
  });

  test("ignores unrelated failing or in-progress migrations in snapshots", () => {
    const result = verifyRetiredMigrations(["migrations:readyOne"], {
      prod: [
        makeStatus({ name: "migrations:readyOne" }),
        makeStatus({
          name: "migrations:unrelatedFailed",
          isDone: false,
          state: "failed",
          error: "unrelated failure",
        }),
      ],
      staging: [
        makeStatus({ name: "migrations:readyOne" }),
        makeStatus({
          name: "migrations:unrelatedRunning",
          isDone: false,
          state: "inProgress",
        }),
      ],
    });

    expect(result).toEqual({
      ok: true,
      ready: ["migrations:readyOne"],
      blocked: [],
    });
  });

  test("matches default-export candidates against canonical and :default status rows", () => {
    const deployments = {
      prod: [
        makeStatus({ name: "migrations/foo" }),
        makeStatus({ name: "topLevel" }),
      ],
      staging: [
        makeStatus({ name: "migrations/foo:default" }),
        makeStatus({ name: "topLevel" }),
      ],
    };

    const nestedCandidates = [
      makeRef("migrations/foo"),
      makeRef("migrations/foo:default"),
      anyApi.migrations.foo.default as unknown as MigrationFunctionReference,
      "migrations/foo",
      "migrations/foo:default",
    ] as const;

    for (const candidate of nestedCandidates) {
      expect(verifyRetiredMigrations([candidate], deployments)).toEqual({
        ok: true,
        ready: ["migrations/foo"],
        blocked: [],
      });
    }

    expect(
      verifyRetiredMigrations(
        [anyApi.topLevel.default as unknown as MigrationFunctionReference],
        deployments,
      ),
    ).toEqual({
      ok: true,
      ready: ["topLevel"],
      blocked: [],
    });

    // Duplicate/contradictory rows across canonical and :default forms fail closed.
    const contradictory = verifyRetiredMigrations([makeRef("migrations/foo")], {
      prod: [
        makeStatus({ name: "migrations/foo", isDone: true, state: "success" }),
        makeStatus({
          name: "migrations/foo:default",
          isDone: false,
          state: "failed",
          error: "stale failure",
        }),
      ],
    });
    expect(contradictory).toEqual({
      ok: false,
      ready: [],
      blocked: [
        {
          name: "migrations/foo",
          reasons: ["prod: found 2 contradictory status entries"],
        },
      ],
    });
  });

  test("handles empty candidates when deployments are valid and non-empty", () => {
    expect(verifyRetiredMigrations([], { prod: [] })).toEqual({
      ok: true,
      ready: [],
      blocked: [],
    });
  });

  test("refuses empty deployments and malformed inputs (fail-closed)", () => {
    expect(() => verifyRetiredMigrations(["migrations:a"], {})).toThrow(
      /at least one deployment/,
    );
    expect(() => verifyRetiredMigrations([], {})).toThrow(
      /at least one deployment/,
    );
    expect(() =>
      verifyRetiredMigrations(
        ["migrations:a"],
        null as unknown as Record<string, MigrationStatus[]>,
      ),
    ).toThrow(/Invalid deployments map/);
    expect(() => verifyRetiredMigrations(["migrations:a"], { "": [] })).toThrow(
      /Invalid deployment name/,
    );
    expect(() =>
      verifyRetiredMigrations(["migrations:a"], { " prod ": [] }),
    ).toThrow(/Invalid deployment name/);
    expect(() =>
      verifyRetiredMigrations(["migrations:a"], {
        prod: "not-an-array" as unknown as MigrationStatus[],
      }),
    ).toThrow(/expected an array/);
    expect(() =>
      verifyRetiredMigrations(["migrations:a"], {
        prod: [
          [makeStatus({ name: "migrations:a" })],
        ] as unknown as MigrationStatus[],
      }),
    ).toThrow(/Invalid status entry\[0\]/);
    expect(() =>
      verifyRetiredMigrations(["migrations:a"], {
        prod: [
          { name: "migrations:a", isDone: true },
        ] as unknown as MigrationStatus[],
      }),
    ).toThrow(/Invalid status entry\[0\]/);
    expect(() =>
      verifyRetiredMigrations(["internal.migrations.a"], { prod: [] }),
    ).toThrow(/Invalid candidate migration/);
    expect(() =>
      verifyRetiredMigrations(["migrations:"], { prod: [] }),
    ).toThrow(/Invalid candidate migration/);
    expect(() =>
      verifyRetiredMigrations(["migrations:a", "migrations:a"], { prod: [] }),
    ).toThrow(/Duplicate candidate migration/);
    expect(() =>
      verifyRetiredMigrations(
        [makeRef("migrations/foo"), makeRef("migrations/foo:default")],
        { prod: [] },
      ),
    ).toThrow(/Duplicate candidate migration "migrations\/foo"/);
  });
});

describe("type contracts", () => {
  test("exports strongly-typed retirement APIs", () => {
    const result = verifyRetiredMigrations(["migrations:a"], {
      prod: [makeStatus({ name: "migrations:a" })],
    });
    expectTypeOf(result).toEqualTypeOf<RetirementVerificationResult>();
    expectTypeOf(result.ok).toEqualTypeOf<boolean>();
    expectTypeOf(result.ready).toEqualTypeOf<string[]>();
    expectTypeOf(result.blocked).toEqualTypeOf<BlockedMigration[]>();

    const retired = ["migrations:old"] as const;
    const migrations = new Migrations(dummyComponent, { retired });
    expectTypeOf(migrations.retired).toEqualTypeOf<readonly string[]>();

    const active = [makeRef("migrations:active")] as const;
    migrations.runner(active, { retired });
    assertNoRetiredMigrationReused(active, retired);
    assertNoRetiredMigrationReused(["migrations:active"] as const, retired);
  });
});
