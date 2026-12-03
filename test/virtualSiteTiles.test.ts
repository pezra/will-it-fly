import { describe, expect, it } from "vitest";
import manifest from "virtual:site-tiles";
import { buildSiteTiles } from "../src/core/sites/buildSiteTiles";
import { regionFiles, sourcesFile } from "./support/catalog";

describe("virtual:site-tiles", () => {
  it("is a tile manifest naming every non-empty cell of the real region files", () => {
    expect(typeof manifest.index).toBe("string");
    const { tiles } = buildSiteTiles(regionFiles(), sourcesFile());
    expect(Object.keys(manifest.cells).sort()).toEqual(Object.keys(tiles).sort());
  });

  it("points at the dev server's tile paths", () => {
    expect(manifest.index).toBe("/@site-tiles/index.json");
    for (const [cell, path] of Object.entries(manifest.cells)) expect(path).toBe(`/@site-tiles/${cell}.json`);
  });
});
