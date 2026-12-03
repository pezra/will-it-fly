import { describe, expect, it } from "vitest";
import { absoluteManifest } from "../../src/ui/siteCatalog";

describe("the hooks that use the tile catalog", () => {
  it("import in node, where there is no document: the catalog is built on first use", async () => {
    await expect(import("../../src/ui/useTravel")).resolves.toHaveProperty("useTravel");
    await expect(import("../../src/ui/useRecommendations")).resolves.toHaveProperty("useRecommendations");
  });
});

describe("absoluteManifest", () => {
  const base = "https://pezra.github.io/will-it-fly/";

  it("resolves the dev server's root-relative paths against the page", () => {
    expect(
      absoluteManifest({ index: "/@site-tiles/index.json", cells: { n38w106: "/@site-tiles/n38w106.json" } }, base),
    ).toEqual({
      index: "https://pezra.github.io/@site-tiles/index.json",
      cells: { n38w106: "https://pezra.github.io/@site-tiles/n38w106.json" },
    });
  });
  it("leaves a build's absolute URLs as they are", () => {
    const built = {
      index: "https://pezra.github.io/will-it-fly/assets/site-index-abc123.json",
      cells: { n38w106: "https://pezra.github.io/will-it-fly/assets/sites-n38w106-def456.json" },
    };
    expect(absoluteManifest(built, base)).toEqual(built);
  });
});
