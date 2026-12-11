import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { fallbackRadarFrames, amountLabel, dayAmountBadge, skyLabel, buildForecastDays, precipOutlook, precipKind, radarFrameLabel, dateKey } from "../weather-detail.js";

const require = createRequire(import.meta.url);
const G = require("../netlify/functions/_weather-grid.js");
const W = require("../netlify/functions/weather.js")._test;
const TZ = "America/Chicago";

// A small gridpoint payload around 2026-12-10 (Chicago is UTC−6).
// Snow falls 18:00–00:00 local on the 10th (00:00–06:00Z on the 11th).
const grid = {
  temperature: { uom: "wmoUnit:degC", values: [
    { validTime: "2026-12-10T12:00:00+00:00/PT6H", value: -5 },
    { validTime: "2026-12-10T18:00:00+00:00/PT6H", value: -2 },
    { validTime: "2026-12-11T00:00:00+00:00/PT6H", value: -4 },
    { validTime: "2026-12-11T06:00:00+00:00/PT18H", value: -8 }
  ] },
  quantitativePrecipitation: { uom: "wmoUnit:mm", values: [
    { validTime: "2026-12-10T12:00:00+00:00/PT12H", value: 0 },
    { validTime: "2026-12-11T00:00:00+00:00/PT6H", value: 7.62 }
  ] },
  snowfallAmount: { uom: "wmoUnit:mm", values: [
    { validTime: "2026-12-11T00:00:00+00:00/PT6H", value: 76.2 }
  ] },
  windGust: { uom: "wmoUnit:km_h-1", values: [{ validTime: "2026-12-10T12:00:00+00:00/P1D", value: 40 }] },
  windSpeed: { uom: "wmoUnit:km_h-1", values: [{ validTime: "2026-12-10T12:00:00+00:00/P1D", value: 20 }] },
  skyCover: { uom: "wmoUnit:percent", values: [{ validTime: "2026-12-10T12:00:00+00:00/P1D", value: 90 }] },
  probabilityOfPrecipitation: { uom: "wmoUnit:percent", values: [
    { validTime: "2026-12-10T12:00:00+00:00/PT12H", value: 10 },
    { validTime: "2026-12-11T00:00:00+00:00/PT6H", value: 90 }
  ] }
};

describe("gridpoint parsing", () => {
  it("reads ISO-8601 durations and intervals", () => {
    expect(G.parseDuration("PT6H")).toBe(6 * 3600000);
    expect(G.parseDuration("P1DT3H")).toBe(27 * 3600000);
    expect(G.parseDuration("PT30M")).toBe(30 * 60000);
    expect(G.parseDuration("nonsense")).toBeNull();
    expect(G.parseValidTime("2026-12-10T12:00:00+00:00/PT6H")).toEqual({ start: Date.parse("2026-12-10T12:00:00Z"), end: Date.parse("2026-12-10T18:00:00Z") });
  });

  it("spreads an interval's total across its hours", () => {
    const m = G.hourlyAccumulation([{ start: 0, end: 4 * 3600000, value: 2 }]);
    expect([...m.values()]).toEqual([0.5, 0.5, 0.5, 0.5]);
  });

  it("totals rain and snow per LOCAL day, converts units, and keeps the hourly series", () => {
    const { days, hourly } = G.buildGridDetail(grid, TZ, { fromMs: Date.parse("2026-12-10T14:00:00Z"), maxDays: 2 });
    expect(days.map((d) => d.date)).toEqual(["2026-12-10", "2026-12-11"]);
    const today = days[0];
    expect(today.isPartial).toBe(true);
    expect(today.snowIn).toBe(3);       // 76.2 mm, all before local midnight
    expect(today.rainIn).toBe(0);       // the 7.62 mm of liquid fell as snow, not rain
    expect(today.gustMax).toBe(25);     // 40 km/h
    expect(today.windMax).toBe(12);
    expect(today.skyAvg).toBe(90);
    expect(today.popMax).toBe(90);
    expect(days[1].snowIn).toBe(0);
    const snowy = hourly.filter((h) => h.snowIn > 0);
    expect(snowy).toHaveLength(6);
    expect(snowy[0].time).toBe("2026-12-11T00:00:00.000Z");
    expect(hourly[0].tempF).toBe(23);   // −5 °C
  });

  it("counts liquid in snow-free hours as rain", () => {
    const g = { quantitativePrecipitation: { uom: "wmoUnit:mm", values: [{ validTime: "2026-12-10T18:00:00+00:00/PT2H", value: 12.7 }] } };
    const { days } = G.buildGridDetail(g, TZ, { fromMs: Date.parse("2026-12-10T14:00:00Z"), maxDays: 1 });
    expect(days[0].rainIn).toBe(0.5);
  });

  it("returns empty detail without gridpoint data", () => {
    expect(G.buildGridDetail(null, TZ)).toEqual({ days: [], hourly: [] });
  });

  it("pulls NWS's own snow range out of the worded forecast", () => {
    expect(G.snowRangeFromText("Snow likely. New snow accumulation of 1 to 3 inches possible.")).toBe("1–3 in");
    expect(G.snowRangeFromText("New snow accumulation of around 2 to 4 inches.")).toBe("2–4 in");
    expect(G.snowRangeFromText("New snow accumulation of less than one inch possible.")).toBe("Less than one inch");
    expect(G.snowRangeFromText("Mostly sunny, with a high near 30.")).toBeNull();
    expect(G.snowRangeFromText("A chance of snow. Chance of precipitation is 30%. Little or no snow accumulation expected.")).toBe("Little or none");
  });
});

describe("radar frames", () => {
  it("lists the last 55 minutes oldest first, labelled by time", () => {
    const frames = W.radarFrameList("2026-12-10T16:05:00Z");
    expect(frames).toHaveLength(12);
    expect(frames[0].minutesAgo).toBe(55);
    expect(frames[0].url).toContain("nexrad-n0q-900913-m55m/{z}/{x}/{y}.png");
    expect(frames[11].minutesAgo).toBe(0);
    expect(frames[11].url).toContain("/nexrad-n0q-900913/{z}");
    expect(frames[11].time).toBe("2026-12-10T16:05:00.000Z");
    expect(frames[10].url).toContain("-m05m/");
    expect(radarFrameLabel(frames[11], TZ)).toBe("10:05 AM");
  });
  it("builds the same frames on the device when the function can't", () => {
    const server = W.radarFrameList(null);
    expect(fallbackRadarFrames().map((f) => f.url)).toEqual(server.map((f) => f.url));
    expect(fallbackRadarFrames()[0].url.startsWith("https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/")).toBe(true);
  });
  it("falls back to minutes-ago labels without a valid time", () => {
    const frames = W.radarFrameList(null);
    expect(frames[0].time).toBeNull();
    expect(radarFrameLabel(frames[0], TZ)).toBe("−55 min");
    expect(radarFrameLabel(frames[11], TZ)).toBe("Now");
  });
});

describe("day detail helpers", () => {
  it("formats amounts the way people say them", () => {
    expect(amountLabel(0)).toBeNull();
    expect(amountLabel(0.005)).toBe("A trace");
    expect(amountLabel(0.05)).toBe("Under 0.1 in");
    expect(amountLabel(0.326)).toBe("0.33 in");
    expect(amountLabel(0.05, { snow: true })).toBe("A dusting");
    expect(amountLabel(2.46, { snow: true })).toBe("2.5 in");
  });
  it("shows a row badge only when there's something to say", () => {
    expect(dayAmountBadge({ snowRange: "1–3 in", snowIn: 2 })).toEqual({ kind: "snow", text: "1–3″" });
    expect(dayAmountBadge({ snowIn: 1.2 })).toEqual({ kind: "snow", text: "1.2″" });
    expect(dayAmountBadge({ rainIn: 0.42 })).toEqual({ kind: "rain", text: "0.42″" });
    expect(dayAmountBadge({ rainIn: 0.02, snowIn: 0 })).toBeNull();
    expect(dayAmountBadge({ snowRange: "Less than one inch", snowIn: 0.05 })).toBeNull();
    // Live case 2026-12-16: grid 0.1 in, NWS "Little or no snow accumulation expected"
    expect(dayAmountBadge({ snowRange: "Little or none", snowIn: 0.1 })).toBeNull();
  });
  it("names cloud cover", () => {
    expect(skyLabel(5)).toBe("Clear");
    expect(skyLabel(50)).toBe("Partly cloudy");
    expect(skyLabel(95)).toBe("Overcast");
  });
  it("joins day/night periods with gridpoint totals by local date", () => {
    const snap = {
      daily: [
        { name: "This Afternoon", startTime: "2026-12-10T12:00:00-06:00", isDaytime: true, detailedForecast: "Cloudy." },
        { name: "Tonight", startTime: "2026-12-10T18:00:00-06:00", isDaytime: false, detailedForecast: "Snow.", snowRange: "2–4 in" },
        { name: "Friday", startTime: "2026-12-11T06:00:00-06:00", isDaytime: true, detailedForecast: "Sunny." }
      ],
      days: [{ date: "2026-12-10", rainIn: 0.3, snowIn: 3, gustMax: 25 }],
      gridHourly: [{ time: "2026-12-11T00:00:00Z", snowIn: 0.5 }, { time: "2026-12-11T13:00:00Z", snowIn: 0 }]
    };
    const days = buildForecastDays(snap, TZ);
    expect(days.map((d) => d.key)).toEqual(["2026-12-10", "2026-12-11"]);
    expect(days[0].dayPeriod.name).toBe("This Afternoon");
    expect(days[0].nightPeriod.name).toBe("Tonight");
    expect(days[0].snowRange).toBe("2–4 in");
    expect(days[0].snowIn).toBe(3);
    expect(days[0].hours).toHaveLength(1);
    expect(days[1].rainIn).toBeNull(); // no grid data → unknown, not zero
  });
  it("dateKey uses the location's calendar", () => {
    expect(dateKey("2026-12-11T03:00:00Z", TZ)).toBe("2026-12-10");
  });
});

describe("precipitation outlook line", () => {
  const now = Date.parse("2026-12-10T19:30:00Z"); // 1:30 PM Chicago
  const hour = (h, pop, desc) => ({ startTime: new Date(Date.parse("2026-12-10T19:00:00Z") + h * 3600000).toISOString(), precipProbabilityPercent: pop, description: desc });
  it("names the kind of precipitation", () => {
    expect(precipKind("Chance Light Snow")).toBe("Snow");
    expect(precipKind("Rain And Snow")).toBe("Snow");
    expect(precipKind("Freezing Drizzle")).toBe("Freezing rain");
    expect(precipKind("Showers And Thunderstorms")).toBe("Storms");
    expect(precipKind("Mostly Sunny")).toBeNull();
  });
  it("says when snow starts and stops, with the amount", () => {
    const hourly = [hour(0, 10, "Cloudy"), hour(1, 20, "Cloudy"), hour(2, 60, "Snow Likely"), hour(3, 80, "Snow"), hour(4, 80, "Snow"), hour(5, 20, "Cloudy")];
    const gridHourly = [2, 3, 4].map((h) => ({ time: hour(h).startTime, snowIn: 0.5, rainIn: 0.05 }));
    const o = precipOutlook({ hourly, gridHourly }, TZ, { now });
    expect(o.kind).toBe("Snow");
    expect(o.text).toBe("Snow likely from about 3 PM to 6 PM · about 1.5 in");
  });
  it("says when ongoing rain ends", () => {
    const hourly = [hour(0, 90, "Rain"), hour(1, 70, "Rain Showers"), hour(2, 10, "Cloudy")];
    expect(precipOutlook({ hourly }, TZ, { now }).text).toBe("Rain until about 3 PM");
  });
  it("stays quiet when nothing is likely", () => {
    const hourly = [hour(0, 10, "Sunny"), hour(1, 30, "Chance Rain Showers"), hour(2, 0, "Clear")];
    expect(precipOutlook({ hourly }, TZ, { now })).toBeNull();
  });
  it("labels tomorrow's start", () => {
    const hourly = Array.from({ length: 24 }, (_, h) => hour(h, h >= 20 ? 70 : 0, h >= 20 ? "Rain" : "Clear"));
    const o = precipOutlook({ hourly }, TZ, { now });
    expect(o.text).toBe("Rain likely from about 9 AM tomorrow");
  });
});

describe("wind chill guidance", async () => {
  const { frostbiteMinutes, frostbiteText, coldOutlook, hourDetail } = await import("../weather-detail.js");
  it("follows the NWS wind chill chart's frostbite bands", () => {
    expect(frostbiteMinutes(-10)).toBeNull();
    expect(frostbiteMinutes(-19)).toBe(30);
    expect(frostbiteMinutes(-33)).toBe(10);
    expect(frostbiteMinutes(-50)).toBe(5);
    expect(frostbiteMinutes(null)).toBeNull();
    expect(frostbiteText(-25)).toBe("Frostbite possible on exposed skin in about 30 minutes");
  });
  it("speaks up for now, or for the coldest hour in the next day, and stays quiet otherwise", () => {
    const now = Date.parse("2026-12-10T18:00:00Z"); // noon Chicago
    expect(coldOutlook({ current: { apparentTemperatureF: -24 } }, TZ, { now }).text).toBe("Wind chill -24° · frostbite on exposed skin in about 30 min");
    const gridHourly = [{ time: "2026-12-11T06:00:00Z", feelsF: -12 }, { time: "2026-12-11T12:00:00Z", feelsF: -35 }, { time: "2026-12-13T12:00:00Z", feelsF: -60 }];
    expect(coldOutlook({ current: { apparentTemperatureF: 5 }, gridHourly }, TZ, { now }).text).toBe("Wind chills near -35° around 6 AM tomorrow · frostbite in about 10 min");
    expect(coldOutlook({ current: { apparentTemperatureF: 5 }, gridHourly: [{ time: "2026-12-11T06:00:00Z", feelsF: -5 }] }, TZ, { now })).toBeNull();
  });
  it("joins an hour with the gridpoint numbers for that hour", () => {
    const snap = {
      hourly: [{ startTime: "2026-12-10T12:00:00-06:00", description: "Snow", temperatureF: 20, precipProbabilityPercent: 80, windMph: 12, windDirectionCardinal: "NW", humidityPercent: 85, dewPointF: 16 }],
      gridHourly: [{ time: "2026-12-10T18:00:00.000Z", feelsF: 8, gustMph: 25, snowIn: 0.4, rainIn: 0, sky: 95 }]
    };
    expect(hourDetail(snap, 0)).toMatchObject({ description: "Snow", tempF: 20, feelsF: 8, pop: 80, snowIn: 0.4, windMph: 12, windDir: "NW", gustMph: 25, humidity: 85, sky: 95 });
    expect(hourDetail(snap, 3)).toBeNull();
  });
});
