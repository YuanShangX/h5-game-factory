import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { eligibleIdeas, readIdeasCsv } from "../src/ideas.js";

describe("supplied creative CSV", () => {
  it("keeps all 57 unused ideas eligible and allocates 20 unique ideas without changing the source", async () => {
    const csvPath = path.resolve(process.cwd(), "../source/ideas/创意玩法清单.csv");
    const before = await readFile(csvPath);
    const ideas = await readIdeasCsv(csvPath);
    const eligible = eligibleIdeas(ideas, [], Number.MAX_SAFE_INTEGER);
    const batch = eligibleIdeas(ideas, [], 20);

    expect(ideas).toHaveLength(715);
    expect(eligible).toHaveLength(57);
    expect(new Set(eligible.map((idea) => idea.id)).size).toBe(57);
    expect(batch).toHaveLength(20);
    expect(new Set(batch.map((idea) => idea.id)).size).toBe(20);
    expect(batch.every((idea) => idea.callCount === "0")).toBe(true);
    expect(await readFile(csvPath)).toEqual(before);
  });
});
