/**
 * The probation mismatch evidence table (step 0 guarantee G6, owner's go
 * 2026-12-12): each row keeps the request's resolution options, and a table
 * created before the column existed gains it.
 */
import { describe, expect, it } from "vitest";
import { recordMismatch } from "./analytics";
import type { Env } from "./types";

/** A D1 stand-in that records statements and their bound values. */
function fakeD1(existingColumns: string[]) {
  const statements: Array<{ sql: string; values: unknown[] }> = [];
  const statement = (sql: string, values: unknown[] = []) => ({
    bind: (...bound: unknown[]) => statement(sql, bound),
    run: async () => {
      statements.push({ sql, values });
      return { success: true };
    },
    all: async () => ({
      results: sql.startsWith("PRAGMA")
        ? existingColumns.map((name) => ({ name }))
        : [],
    }),
  });
  return {
    statements,
    db: { prepare: (sql: string) => statement(sql) } as unknown as D1Database,
  };
}

const record = {
  did: "did:webvh:QmScid:example.com",
  method: "webvh",
  provider: "godiddy",
  reason: "coreMismatch",
  localDocument: { id: "did:webvh:QmScid:example.com" },
  upstreamDocument: { id: "did:webvh:QmScid:example.com" },
};

describe("recordMismatch", () => {
  it("stores the request's options as JSON, NULL when there are none, and adds the column to an older table", async () => {
    const { db, statements } = fakeD1([
      "id",
      "ts",
      "did",
      "method",
      "provider",
      "reason",
      "local_document",
      "upstream_document",
    ]);
    const env = { DB: db } as Env;
    await recordMismatch(env, { ...record, options: { versionId: "2-QmA" } });
    await recordMismatch(env, { ...record, options: {} });

    expect(statements.map((s) => s.sql)).toContainEqual(
      "ALTER TABLE verification_mismatches ADD COLUMN options TEXT",
    );
    const inserts = statements.filter((s) =>
      s.sql.includes("INSERT INTO verification_mismatches"),
    );
    expect(inserts).toHaveLength(2);
    expect(inserts[0].sql).toContain("upstream_document, options");
    expect(inserts[0].values.at(-1)).toBe(
      JSON.stringify({ versionId: "2-QmA" }),
    );
    expect(inserts[1].values.at(-1)).toBeNull();
  });
});
