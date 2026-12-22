// migrations/2026-12-14-photos-household.sql against PGlite with row security:
// moving photos between Personal and Household, the moves trail, and who removed a
// photo (PHOTOS_DESIGN.md §19).

import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createDocumentsDatabase, asUser, USERS, GROUP } from "./documents-pglite-harness.js";

const { alex, wife, stranger } = USERS;
const PERSONAL = `u-${alex}`;
const isErr = (r) => typeof r === "string";
const id = (n) => `c0000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const read = (f) => readFileSync(fileURLToPath(new URL(`../migrations/${f}`, import.meta.url)), "utf8");

let db;
beforeAll(async () => {
  db = await createDocumentsDatabase();
  await db.exec(read("2026-11-16-photos.sql"));
  await db.exec(read("2026-12-14-photos-household.sql"));
  await db.exec(read("2026-12-14-photos-household.sql")); // re-runnable
  await asUser(db, alex, `insert into public.photo_items (id, scope) values ($1, $2), ($3, $2)`, [id(1), PERSONAL, id(2)]);
  await asUser(db, wife, `insert into public.photo_items (id, scope) values ($1, $2)`, [id(3), GROUP]);
}, 60_000);

describe("moving between Personal and Household", () => {
  it("Alex moves his photo to Household; his wife then sees it, and Personal's trail says it left", async () => {
    expect(isErr(await asUser(db, alex, `update public.photo_items set scope = $2 where id = $1`, [id(1), GROUP]))).toBe(false);
    expect((await asUser(db, wife, `select id from public.photo_items where id = $1`, [id(1)])).length).toBe(1);
    expect((await asUser(db, alex, `select photo_id, from_scope from public.photo_moves where from_scope = $1`, [PERSONAL]))).toEqual([{ photo_id: id(1), from_scope: PERSONAL }]);
    // The partner can't read Personal's trail
    expect(await asUser(db, wife, `select photo_id from public.photo_moves where from_scope = $1`, [PERSONAL])).toEqual([]);
  });

  it("a household member can't move a photo into someone else's Personal; a stranger can't touch it", async () => {
    await asUser(db, wife, `update public.photo_items set scope = $2 where id = $1`, [id(3), PERSONAL]);
    expect((await db.query(`select scope from public.photo_items where id = $1`, [id(3)])).rows[0].scope).toBe(GROUP);
    await asUser(db, stranger, `update public.photo_items set scope = 'u-x' where id = $1`, [id(1)]);
    expect((await db.query(`select scope from public.photo_items where id = $1`, [id(1)])).rows[0].scope).toBe(GROUP);
  });

  it("moving back leaves a trail in Household; nobody can write the trail directly", async () => {
    await asUser(db, alex, `update public.photo_items set scope = $2 where id = $1`, [id(1), PERSONAL]);
    expect((await asUser(db, wife, `select photo_id from public.photo_moves where from_scope = $1`, [GROUP])).map((r) => r.photo_id)).toEqual([id(1)]);
    expect(isErr(await asUser(db, alex, `insert into public.photo_moves (photo_id, from_scope) values ($1, $2)`, [id(2), GROUP]))).toBe(true);
    expect(isErr(await asUser(db, alex, `delete from public.photo_moves`))).toBe(true);
  });
});

describe("who removed a photo", () => {
  it("records the person who set deleted_at, keeps it while deleted, clears it on put back, and can't be set by hand", async () => {
    await asUser(db, alex, `update public.photo_items set deleted_at = now() where id = $1`, [id(3)]); // the partner's photo, removed by the owner
    expect((await db.query(`select deleted_by from public.photo_items where id = $1`, [id(3)])).rows[0].deleted_by).toBe(alex);
    await asUser(db, wife, `update public.photo_items set favorite = true where id = $1`, [id(3)]);
    expect((await db.query(`select deleted_by from public.photo_items where id = $1`, [id(3)])).rows[0].deleted_by).toBe(alex);
    expect(isErr(await asUser(db, wife, `update public.photo_items set deleted_by = $2 where id = $1`, [id(3), wife]))).toBe(true);
    await asUser(db, wife, `update public.photo_items set deleted_at = null where id = $1`, [id(3)]);
    expect((await db.query(`select deleted_by from public.photo_items where id = $1`, [id(3)])).rows[0].deleted_by).toBeNull();
  });
});
