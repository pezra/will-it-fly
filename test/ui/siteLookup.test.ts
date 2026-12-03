import { describe, expect, it } from "vitest";
import { appUpdatedLine, couldNotLoadSite } from "../../src/ui/format";
import { lookupFor, siteLookupNote, sitePageMode } from "../../src/ui/siteLookup";
import type { LookupState } from "../../src/ui/siteLookup";
import { testLaunch, testSite } from "../support/builders";

const fly = testSite({ id: "x/fly" });
const kite = testSite({ id: "x/kite", kind: "kiting", launches: [testLaunch({ kind: "kite" })] });

describe("lookupFor", () => {
  const state: LookupState = { id: "x/a", attempt: 0, result: { status: "found", site: fly } };

  it("is loading with no state", () => {
    expect(lookupFor(undefined, "x/a", 0)).toEqual({ status: "loading" });
  });

  it("gives the result of a matching id and attempt", () => {
    expect(lookupFor(state, "x/a", 0)).toEqual({ status: "found", site: fly });
    expect(lookupFor({ id: "x/a", attempt: 2, result: { status: "unknown" } }, "x/a", 2)).toEqual({ status: "unknown" });
    expect(lookupFor({ id: "x/a", attempt: 0, result: { status: "failed", notFound: true } }, "x/a", 0)).toEqual({
      status: "failed",
      notFound: true,
    });
  });

  it("is loading for another site's page, navigating from A to B", () => {
    expect(lookupFor(state, "x/b", 0)).toEqual({ status: "loading" });
  });

  it("is loading after a retry, until the new attempt has its result", () => {
    const failed: LookupState = { id: "x/a", attempt: 0, result: { status: "failed", notFound: false } };
    expect(lookupFor(failed, "x/a", 1)).toEqual({ status: "loading" });
  });

  it("is loading for a state that has no result yet", () => {
    expect(lookupFor({ id: "x/a", attempt: 0 }, "x/a", 0)).toEqual({ status: "loading" });
  });
});

describe("sitePageMode", () => {
  it("is the found site's kind", () => {
    expect(sitePageMode({ status: "found", site: kite })).toBe("kiting");
    expect(sitePageMode({ status: "found", site: fly })).toBe("flying");
  });
  it("is Fly for everything else", () => {
    expect(sitePageMode({ status: "loading" })).toBe("flying");
    expect(sitePageMode({ status: "unknown" })).toBe("flying");
    expect(sitePageMode({ status: "failed", notFound: false })).toBe("flying");
  });
});

describe("siteLookupNote", () => {
  it("says nothing while loading or once found", () => {
    expect(siteLookupNote({ status: "loading" })).toBeUndefined();
    expect(siteLookupNote({ status: "found", site: fly })).toBeUndefined();
  });
  it("says there is no such site for an unknown id, with no Retry", () => {
    expect(siteLookupNote({ status: "unknown" })).toEqual({ message: "No site with that id.", retry: false });
  });
  it("says it couldn't load the site for a failure, with a Retry", () => {
    expect(siteLookupNote({ status: "failed", notFound: false })).toEqual({ message: couldNotLoadSite, retry: true });
    expect(couldNotLoadSite).toBe("Couldn't load this site.");
  });
  it("says the app has been updated when the file was gone, with no Retry", () => {
    expect(siteLookupNote({ status: "failed", notFound: true })).toEqual({ message: appUpdatedLine, retry: false });
  });
});
