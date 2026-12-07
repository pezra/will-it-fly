import { describe, expect, it } from "vitest";
import {
  FORECAST_MODELS,
  MAX_DAYS_AHEAD,
  MODEL_NAMES,
  lastDayAhead,
  modelOrder,
  ringModel,
} from "../../../src/core/forecast/forecastModels";
import { coversSite } from "../../../src/core/forecast/openMeteoClient";
import { inRrfsArea } from "../../../src/core/forecast/rrfsArea";
import { testLaunch } from "../../support/builders";

const at = (latitude: number, longitude: number) => ({ latitude, longitude });

describe("modelOrder", () => {
  it("putsTheChosenModelFirstAndKeepsTheRestInDefaultOrder", () => {
    for (const chosen of MODEL_NAMES) {
      const order = modelOrder(chosen);
      expect(order[0]).toBe(chosen);
      expect(order.slice(1)).toEqual(MODEL_NAMES.filter((name) => name !== chosen));
    }
  });
});

describe("lastDayAhead", () => {
  it("isTheRangeInWholeDaysLessADay", () => {
    expect(lastDayAhead(FORECAST_MODELS.rrfs)).toBe(2);
    expect(lastDayAhead(FORECAST_MODELS.ecmwf)).toBe(14);
    expect(lastDayAhead(FORECAST_MODELS.gfs)).toBe(15);
  });

  it("givesMaxDaysAheadAsTheFarthestModel", () => {
    expect(MAX_DAYS_AHEAD).toBe(15);
  });
});

describe("ringModel", () => {
  it("isTheFinestGridAmongTheModelsInAnyOrder", () => {
    expect(ringModel(["ecmwf", "rrfs"])).toBe("rrfs");
    expect(ringModel(["rrfs", "ecmwf"])).toBe("rrfs");
    expect(ringModel(["ecmwf"])).toBe("ecmwf");
    expect(ringModel(["rrfs"])).toBe("rrfs");
    expect(ringModel([])).toBeUndefined();
  });
});

describe("FORECAST_MODELS", () => {
  it("rrfsCoversWhereInRrfsAreaSays", () => {
    for (const [lat, lon] of [[39.55, -107.32], [49.3, -123.1], [21.138123, -122.719528], [-33.4, -70.6]] as const) {
      expect(FORECAST_MODELS.rrfs.covers(at(lat, lon))).toBe(inRrfsArea(at(lat, lon)));
    }
  });

  it("ecmwfCoversLosTanques", () => {
    expect(FORECAST_MODELS.ecmwf.covers(at(-33.4, -70.6))).toBe(true);
  });

  it("describesEachModel", () => {
    expect(FORECAST_MODELS.rrfs).toMatchObject({ label: "RRFS", gridKm: 3, daylight: false, mayLackData: true });
    expect(FORECAST_MODELS.ecmwf).toMatchObject({ label: "ECMWF", gridKm: 9, daylight: true, mayLackData: false });
    expect(FORECAST_MODELS.rrfs.range.total({ unit: "hours" })).toBe(84);
    expect(FORECAST_MODELS.ecmwf.range.total({ unit: "hours" })).toBe(360);
  });
});

describe("coversSite", () => {
  it("rrfsCoversBoulderButNotLosTanques", () => {
    const boulder = [testLaunch({ id: "x/boulder", coordinate: at(40.0, -105.3) })];
    const losTanques = [testLaunch({ id: "x/los-tanques", coordinate: at(-33.4, -70.6) })];
    expect(coversSite("rrfs", boulder)).toBe(true);
    expect(coversSite("rrfs", losTanques)).toBe(false);
    expect(coversSite("ecmwf", losTanques)).toBe(true);
  });
});
