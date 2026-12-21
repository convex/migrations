import { getFunctionName, type FunctionReference } from "convex/server";
import type { MigrationArgs, MigrationStatus } from "../shared.js";

export type MigrationFunctionReference = FunctionReference<
  "mutation",
  "internal",
  MigrationArgs
>;

export type RetiredMigrationOptions = {
  /**
   * Optional prefix matching `Migrations` `migrationsLocationPrefix`
   * (for example `"migrations:"` or `"migrations/"`), applied to bare
   * shorthand migration names that do not already contain `":"` or `"/"`.
   */
  migrationsLocationPrefix?: string;
};

export type BlockedMigration = {
  /** Canonical migration name that is not ready to retire. */
  name: string;
  /** Per-deployment reasons explaining why retirement is blocked. */
  reasons: string[];
};

export type RetirementVerificationResult = {
  /** True iff every candidate is verified complete across every deployment. */
  ok: boolean;
  /** Canonical names of candidates safe to retire. */
  ready: string[];
  /** Candidates blocked from retirement, with per-deployment reasons. */
  blocked: BlockedMigration[];
};

const DEFAULT_EXPORT_SUFFIX = ":default";
const SOURCE_EXTENSION_PATTERN = /\.(?:[cm]?[jt]sx?)$/i;
const DIR_SEGMENT_PATTERN = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;
const FILE_SEGMENT_PATTERN = /^[A-Za-z0-9_-]+$/;
const EXPORT_NAME_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * Applies `migrationsLocationPrefix` when configured and the name is a bare
 * shorthand (containing neither `":"` nor `"/"`), matching
 * `Migrations.prefixedName`.
 */
export function applyMigrationLocationPrefix(
  name: string,
  migrationsLocationPrefix?: string,
): string {
  return migrationsLocationPrefix && !name.includes(":") && !name.includes("/")
    ? `${migrationsLocationPrefix}${name}`
    : name;
}

/**
 * Canonicalizes a Convex default-export function name by stripping a trailing
 * `":default"` suffix (matching `convex/server`'s `getFunctionName` on
 * generated `api` / `internal` references, where `internal.migrations.foo.default`
 * resolves to `"migrations/foo"` and `internal.foo.default` resolves to `"foo"`).
 */
export function canonicalizeDefaultExportName(name: string): string {
  if (
    name.endsWith(DEFAULT_EXPORT_SUFFIX) &&
    name.length > DEFAULT_EXPORT_SUFFIX.length &&
    name.indexOf(":") === name.length - DEFAULT_EXPORT_SUFFIX.length
  ) {
    return name.slice(0, -DEFAULT_EXPORT_SUFFIX.length);
  }
  return name;
}

function validateMigrationsLocationPrefix(prefix: unknown): void {
  if (prefix === undefined || prefix === "") {
    return;
  }
  if (typeof prefix !== "string") {
    throw new Error(
      `Invalid migrationsLocationPrefix: expected a string, got ${typeof prefix}.`,
    );
  }
  if (/\s/.test(prefix)) {
    throw new Error(
      `Invalid migrationsLocationPrefix ${JSON.stringify(prefix)}: prefix must not contain whitespace.`,
    );
  }
  if (!prefix.includes(":") && !prefix.endsWith("/")) {
    throw new Error(
      `Invalid migrationsLocationPrefix ${JSON.stringify(prefix)}: expected a module prefix containing ":" (for example "migrations:") or a directory prefix ending with "/" (for example "migrations/").`,
    );
  }
}

function validateCanonicalMigrationName(
  resolvedName: string,
  rawName: string,
  label: string,
): string {
  const parts = resolvedName.split(":");
  if (parts.length > 2) {
    throw new Error(
      `Invalid ${label} ${JSON.stringify(rawName)}: expected a canonical Convex function name like "migrations:myMigration", "migrations/foo:bar", or "migrations/foo" (at most one ":").`,
    );
  }

  const modulePath = parts[0]!;
  const exportName = parts.length === 2 ? parts[1]! : undefined;
  const segments = modulePath.split("/");
  const lastSegment = segments[segments.length - 1]!;

  if (
    !lastSegment.startsWith(".") &&
    SOURCE_EXTENSION_PATTERN.test(lastSegment)
  ) {
    throw new Error(
      `Invalid ${label} ${JSON.stringify(rawName)}: omit file extensions from canonical Convex function names (for example "migrations:myMigration" or "migrations/myMigration" instead of "migrations.ts:myMigration").`,
    );
  }

  const dirSegments = segments.slice(0, -1);
  if (
    dirSegments.some((segment) => !DIR_SEGMENT_PATTERN.test(segment)) ||
    !FILE_SEGMENT_PATTERN.test(lastSegment)
  ) {
    throw new Error(
      `Invalid ${label} ${JSON.stringify(rawName)}: invalid module path ${JSON.stringify(modulePath)}.`,
    );
  }

  if (exportName !== undefined) {
    if (!EXPORT_NAME_PATTERN.test(exportName)) {
      throw new Error(
        `Invalid ${label} ${JSON.stringify(rawName)}: invalid export name ${JSON.stringify(exportName)}.`,
      );
    }
    if (exportName === "default") {
      return modulePath;
    }
    return `${modulePath}:${exportName}`;
  }

  return modulePath;
}

function validateAndResolveStringName(
  rawName: unknown,
  label: string,
  options?: RetiredMigrationOptions,
): string {
  if (typeof rawName !== "string") {
    throw new Error(
      `Invalid ${label}: expected a string, got ${typeof rawName}.`,
    );
  }
  if (rawName.length === 0 || rawName.trim().length === 0) {
    throw new Error(`Invalid ${label}: migration name cannot be empty.`);
  }
  if (rawName !== rawName.trim() || /\s/.test(rawName)) {
    throw new Error(
      `Invalid ${label} ${JSON.stringify(rawName)}: migration name must not contain whitespace.`,
    );
  }
  const resolved = applyMigrationLocationPrefix(
    rawName,
    options?.migrationsLocationPrefix,
  );
  return validateCanonicalMigrationName(resolved, rawName, label);
}

function resolveNameOrRef(
  nameOrRef: string | MigrationFunctionReference,
  label: string,
  options?: RetiredMigrationOptions,
): string {
  if (typeof nameOrRef === "string") {
    return validateAndResolveStringName(nameOrRef, label, options);
  }
  const fnName = getFunctionName(nameOrRef);
  return validateAndResolveStringName(fnName, label);
}

/**
 * Validates and normalizes a list of retired migration tombstone names.
 *
 * Fails closed on empty, whitespace-containing, malformed, or duplicate names.
 * Canonicalizes default-export names by stripping trailing `":default"` so
 * `"migrations/foo:default"` and `"migrations/foo"` normalize identically to
 * Convex's `getFunctionName`.
 * Returns a fresh array of canonical Convex function names (e.g.
 * `"migrations:myMigration"`, `"migrations/foo:bar"`, or `"migrations/foo"`).
 */
export function validateRetiredMigrations(
  retired: readonly string[],
  options?: RetiredMigrationOptions,
): string[] {
  validateMigrationsLocationPrefix(options?.migrationsLocationPrefix);
  if (!Array.isArray(retired)) {
    throw new Error("Invalid retired migrations list: expected an array.");
  }

  const normalized: string[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < retired.length; i++) {
    const raw = retired[i];
    const canonical = validateAndResolveStringName(
      raw,
      `retired migration entry[${i}]`,
      options,
    );
    if (seen.has(canonical)) {
      throw new Error(
        `Duplicate retired migration tombstone ${JSON.stringify(canonical)} at index ${i}.`,
      );
    }
    seen.add(canonical);
    normalized.push(canonical);
  }

  return normalized;
}

/**
 * Throws a descriptive error if any name in `names` is present in `retiredSet`.
 * Deduplicates collisions while preserving first-seen order.
 */
export function assertNamesNotRetired(
  names: readonly string[],
  retiredSet: ReadonlySet<string>,
  action: "register" | "run" = "run",
): void {
  if (retiredSet.size === 0 || names.length === 0) {
    return;
  }

  const collisions: string[] = [];
  const seen = new Set<string>();

  for (const name of names) {
    const canonical = canonicalizeDefaultExportName(name);
    if (retiredSet.has(canonical) && !seen.has(canonical)) {
      seen.add(canonical);
      collisions.push(canonical);
    }
  }

  if (collisions.length === 0) {
    return;
  }

  const list = collisions.map((name) => JSON.stringify(name)).join(", ");
  const noun =
    collisions.length === 1
      ? "retired migration name"
      : "retired migration names";
  throw new Error(
    `Cannot ${action} ${noun}: ${list}. ` +
      "@convex-dev/migrations tracks completion by function name and skips completed names. " +
      "Define a new migration under a new name instead.",
  );
}

/**
 * Asserts that:
 * 1. `retired` is a valid, duplicate-free list of retired migration tombstones.
 * 2. No migration in `activeMigrations` reuses a retired migration name.
 *
 * Pure helper suitable for unit tests and CI without booting Convex.
 */
export function assertNoRetiredMigrationReused(
  activeMigrations: readonly (string | MigrationFunctionReference)[],
  retired: readonly string[],
  options?: RetiredMigrationOptions,
): void {
  const validatedRetired = validateRetiredMigrations(retired, options);
  if (!Array.isArray(activeMigrations)) {
    throw new Error("Invalid active migrations list: expected an array.");
  }

  const retiredSet = new Set(validatedRetired);
  const activeNames = activeMigrations.map((entry, index) =>
    resolveNameOrRef(entry, `active migration entry[${index}]`, options),
  );

  assertNamesNotRetired(activeNames, retiredSet, "register");
}

function validateDeploymentSnapshot(
  deploymentName: string,
  statuses: unknown,
): readonly MigrationStatus[] {
  if (
    deploymentName.length === 0 ||
    deploymentName.trim().length === 0 ||
    deploymentName !== deploymentName.trim()
  ) {
    throw new Error(
      `Invalid deployment name ${JSON.stringify(deploymentName)}: deployment names must be non-empty trimmed strings.`,
    );
  }
  if (!Array.isArray(statuses)) {
    throw new Error(
      `Invalid status snapshot for deployment ${JSON.stringify(deploymentName)}: expected an array of MigrationStatus entries.`,
    );
  }
  for (let i = 0; i < statuses.length; i++) {
    const row = statuses[i];
    if (
      typeof row !== "object" ||
      row === null ||
      Array.isArray(row) ||
      typeof (row as { name?: unknown }).name !== "string" ||
      typeof (row as { isDone?: unknown }).isDone !== "boolean" ||
      typeof (row as { state?: unknown }).state !== "string"
    ) {
      throw new Error(
        `Invalid status entry[${i}] for deployment ${JSON.stringify(deploymentName)}: expected a MigrationStatus object with string "name", boolean "isDone", and string "state".`,
      );
    }
  }
  return statuses as readonly MigrationStatus[];
}

function areStatusEntriesConflicting(
  entries: readonly MigrationStatus[],
): boolean {
  const first = entries[0]!;
  for (let i = 1; i < entries.length; i++) {
    const current = entries[i]!;
    if (
      current.isDone !== first.isDone ||
      current.state !== first.state ||
      (current.error ?? null) !== (first.error ?? null)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Verifies whether candidate migrations have completed cleanly across every
 * provided deployment before retiring their modules to `retired` tombstones.
 *
 * Fails closed:
 * - Throws if `deployments` is empty or contains malformed snapshots.
 * - Throws if `candidates` contains malformed or duplicate names.
 * - Blocks a candidate if it is missing from any deployment, has duplicate or
 *   contradictory status rows, has `isDone !== true`, `state !== "success"`, or
 *   `error != null`.
 */
export function verifyRetiredMigrations(
  candidates: readonly (string | MigrationFunctionReference)[],
  deployments: Readonly<Record<string, readonly MigrationStatus[]>>,
  options?: RetiredMigrationOptions,
): RetirementVerificationResult {
  validateMigrationsLocationPrefix(options?.migrationsLocationPrefix);
  if (
    typeof deployments !== "object" ||
    deployments === null ||
    Array.isArray(deployments)
  ) {
    throw new Error(
      "Invalid deployments map: expected a non-empty record mapping deployment names to MigrationStatus arrays.",
    );
  }

  const deploymentNames = Object.keys(deployments);
  if (deploymentNames.length === 0) {
    throw new Error(
      "verifyRetiredMigrations requires at least one deployment status snapshot.",
    );
  }

  const indexedByDeployment: Array<{
    deploymentName: string;
    byName: Map<string, MigrationStatus[]>;
  }> = [];

  for (const deploymentName of deploymentNames) {
    const statuses = validateDeploymentSnapshot(
      deploymentName,
      deployments[deploymentName],
    );
    const byName = new Map<string, MigrationStatus[]>();
    for (const row of statuses) {
      const canonicalRowName = canonicalizeDefaultExportName(row.name);
      const existing = byName.get(canonicalRowName);
      if (existing) {
        existing.push(row);
      } else {
        byName.set(canonicalRowName, [row]);
      }
    }
    indexedByDeployment.push({ deploymentName, byName });
  }

  if (!Array.isArray(candidates)) {
    throw new Error("Invalid candidates list: expected an array.");
  }

  const resolvedCandidates: string[] = [];
  const seenCandidates = new Set<string>();
  for (let i = 0; i < candidates.length; i++) {
    const canonical = resolveNameOrRef(
      candidates[i]!,
      `candidate migration entry[${i}]`,
      options,
    );
    if (seenCandidates.has(canonical)) {
      throw new Error(
        `Duplicate candidate migration ${JSON.stringify(canonical)} at index ${i}.`,
      );
    }
    seenCandidates.add(canonical);
    resolvedCandidates.push(canonical);
  }

  const ready: string[] = [];
  const blocked: BlockedMigration[] = [];

  for (const candidate of resolvedCandidates) {
    const reasons: string[] = [];

    for (const { deploymentName, byName } of indexedByDeployment) {
      const matches = byName.get(candidate);
      if (!matches || matches.length === 0) {
        reasons.push(`${deploymentName}: missing from status snapshot`);
        continue;
      }

      if (matches.length > 1) {
        const kind = areStatusEntriesConflicting(matches)
          ? "contradictory"
          : "duplicate";
        reasons.push(
          `${deploymentName}: found ${matches.length} ${kind} status entries`,
        );
        continue;
      }

      const status = matches[0]!;
      if (status.isDone !== true) {
        reasons.push(
          `${deploymentName}: migration is not done (state: ${JSON.stringify(status.state)})`,
        );
      } else if (status.state !== "success") {
        reasons.push(
          `${deploymentName}: expected state "success", got ${JSON.stringify(status.state)}`,
        );
      }

      if (status.error != null) {
        reasons.push(
          `${deploymentName}: migration reported error (${JSON.stringify(status.error)})`,
        );
      }
    }

    if (reasons.length === 0) {
      ready.push(candidate);
    } else {
      blocked.push({ name: candidate, reasons });
    }
  }

  return {
    ok: blocked.length === 0,
    ready,
    blocked,
  };
}
