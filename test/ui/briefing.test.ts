import { describe, expect, it } from "vitest";
import { testLaunch, testSite } from "../support/builders";
import { date } from "../support/time";
import type { Site } from "../../src/core/sites/site";
import {
  BRIEFING_CLAUDE_MODEL,
  briefingLinks,
  briefingPrompt,
  copyPrompt,
  showsBriefing,
} from "../../src/ui/briefing";

const lookout = testLaunch({
  name: "Lookout",
  coordinate: { latitude: 39.12345, longitude: -105.6789 },
  elevationFt: 7500,
  directions: { ok: [{ from: 250, to: 310 }], ideal: [{ from: 270, to: 290 }] },
});
const meadow = testLaunch({
  name: "Meadow",
  limits: { minMph: 8, maxMph: 20, gustFactorMph: 5 },
  directions: { ok: [], ideal: [] },
});
const site: Site = testSite({
  name: "Fixture Peak",
  sourceURL: "https://example.com/fixture-peak",
  rating: "P9",
  launches: [lookout, meadow],
  notes: "Park at the lower lot.",
  soaring: { notes: "Ridge works in west wind." },
  xc: { notes: "Fly north along the range." },
});
const prompt = briefingPrompt(site, date("2026-11-16"), "imperial");

describe("briefingPrompt", () => {
  it("names the day and the site", () => {
    expect(prompt).toContain("Monday, November 16, 2026");
    expect(prompt).toContain("Fixture Peak");
    expect(prompt).toContain(site.sourceURL);
  });

  it("words a launch line from the site page's labels", () => {
    expect(prompt).toContain(
      "- Lookout: 39.12345, -105.67890, 7,500 ft. Works best 270–290° (W–WNW). OK 250–310° (WSW–NW). Wind limits 5–18 mph, ideal 10 mph, gust factor 6 mph.",
    );
  });

  it("asks for and gives numbers in the pilot's units", () => {
    expect(prompt).toContain("Give times in the site's local time, wind in mph and heights in feet.");
    const metric = briefingPrompt(site, date("2026-11-16"), "metric");
    expect(metric).toContain("Give times in the site's local time, wind in km/h and heights in meters.");
    expect(metric).toContain(
      "- Lookout: 39.12345, -105.67890, 2,286 m. Works best 270–290° (W–WNW). OK 250–310° (WSW–NW). Wind limits 8–29 km/h, ideal 16 km/h, gust factor 10 km/h.",
    );
  });

  it("gives each launch its own limits and handles missing directions", () => {
    const line = prompt.split("\n").find((l) => l.startsWith("- Meadow:"));
    expect(line).toContain("Directions: not curated.");
    expect(line).not.toContain("OK none");
    expect(line).not.toContain("Works best");
    expect(line).toContain("Wind limits 8–20 mph, gust factor 5 mph");
  });

  it("prints a zero-width ideal arc as a single heading", () => {
    const one = testSite({
      launches: [testLaunch({ name: "Spike", directions: { ok: [{ from: 250, to: 310 }], ideal: [{ from: 270, to: 270 }] } })],
    });
    expect(briefingPrompt(one, date("2026-11-16"), "imperial")).toContain("Works best 270° (W). OK 250–310° (WSW–NW).");
  });

  it("says anywhere in the OK range for an empty ideal", () => {
    const any = testSite({
      launches: [testLaunch({ name: "Wide", directions: { ok: [{ from: 250, to: 310 }], ideal: [] } })],
    });
    expect(briefingPrompt(any, date("2026-11-16"), "imperial")).toContain("Works best anywhere in the OK range. OK 250–310°");
  });

  it("notes placeholder limits on a launch that uses defaulted site limits", () => {
    const d = testSite({ limitsDefaulted: true, launches: [testLaunch({ name: "Plain" }), meadow] });
    const lines = briefingPrompt(d, date("2026-11-16"), "imperial").split("\n");
    const plain = lines.find((l) => l.startsWith("- Plain:"));
    expect(plain).toMatch(/Wind limits .+ mph \(the site guide publishes no limits; these are this app's placeholder defaults\)\.$/);
    const own = lines.find((l) => l.startsWith("- Meadow:"));
    expect(own).not.toContain("placeholder");
  });

  it("asks for current forecasts and the briefing items", () => {
    for (const phrase of [
      "not climatology",
      "say so instead of guessing",
      "gusts",
      "lapse rate",
      "cloud base",
      "overdevelopment",
      "thunderstorm",
      "fronts",
      "troughs",
      "storm systems",
      "outflow",
      "best time window",
      "go or no-go",
      "site's local time",
    ]) {
      expect(prompt).toContain(phrase);
    }
  });

  it("includes the notes lines when present and leaves them out when absent", () => {
    expect(prompt).toContain("Site notes: Park at the lower lot.");
    expect(prompt).toContain("Soaring: Ridge works in west wind.");
    expect(prompt).toContain("XC: Fly north along the range.");
    const bare = briefingPrompt(testSite(), date("2026-11-16"), "imperial");
    for (const label of ["Site notes:", "Soaring:", "XC:"]) expect(bare).not.toContain(label);
  });

  it("leaves out curation notes", () => {
    const p = briefingPrompt(testSite({ curationNotes: "elevation from Open-Meteo" }), date("2026-11-16"), "imperial");
    expect(p).not.toContain("elevation from Open-Meteo");
  });

  it("carries nothing of the app's verdict", () => {
    expect(prompt).not.toContain("P9");
  });
});

describe("briefingPrompt tow launches", () => {
  it("marks a tow launch's line and not a foot launch's", () => {
    const site = testSite({ launches: [testLaunch({ name: "Ridge", kind: "foot" }), testLaunch({ name: "Field", kind: "tow" })] });
    const lines = briefingPrompt(site, date("2026-06-01"), "imperial").split("\n");
    expect(lines.find((l) => l.startsWith("- Field"))).toMatch(/^- Field \(tow launch\): /);
    expect(lines.find((l) => l.startsWith("- Ridge"))).toMatch(/^- Ridge: /);
  });
});

describe("briefingLinks", () => {
  const tricky = "a & b # c ? d\nline two 270°";
  const links = briefingLinks(tricky);

  it("points at each service's prefill URL", () => {
    expect(links.claude.startsWith("https://claude.ai/new?")).toBe(true);
    expect(links.chatgpt.startsWith("https://chatgpt.com/?q=")).toBe(true);
  });

  it("asks claude.ai for Opus", () => {
    expect(BRIEFING_CLAUDE_MODEL).toBe("claude-opus-5-5");
    expect(new URL(links.claude).searchParams.get("model")).toBe(BRIEFING_CLAUDE_MODEL);
  });

  it("encodes the prompt so it decodes back whole", () => {
    for (const url of [links.claude, links.chatgpt]) {
      const query = url.slice(url.indexOf("q=") + 2);
      expect(query).not.toMatch(/[&#? \n]/);
      expect(decodeURIComponent(query)).toBe(tricky);
    }
  });
});

describe("showsBriefing", () => {
  it("shows for an open flying site on a day that isn't over", () => {
    expect(showsBriefing(testSite(), false)).toBe(true);
  });
  it("hides for kiting parks, closed sites and a finished day", () => {
    expect(showsBriefing(testSite({ kind: "kiting", launches: [testLaunch({ kind: "kite" })] }), false)).toBe(false);
    expect(showsBriefing(testSite({ status: { state: "closed", reason: "x" } }), false)).toBe(false);
    expect(showsBriefing(testSite(), true)).toBe(false);
  });
});

describe("copyPrompt", () => {
  it("fails without a clipboard", async () => {
    expect(await copyPrompt(undefined, "hi")).toBe("failed");
  });
  it("fails when writeText throws or rejects", async () => {
    const throws = {
      writeText: (): Promise<void> => {
        throw new Error("denied");
      },
    };
    const rejects = { writeText: () => Promise.reject(new Error("denied")) };
    expect(await copyPrompt(throws, "hi")).toBe("failed");
    expect(await copyPrompt(rejects, "hi")).toBe("failed");
  });
  it("copies the text it was given", async () => {
    let written: string | undefined;
    const ok = {
      writeText: (t: string) => {
        written = t;
        return Promise.resolve();
      },
    };
    expect(await copyPrompt(ok, "hello")).toBe("copied");
    expect(written).toBe("hello");
  });
});
