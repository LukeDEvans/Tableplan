import { describe, it, expect } from "vitest";
import {
  WEEK_DAYS, weekStartFor, weekKeyForDateKey, dayIdForDateKey, isLegacyWeekKey, legacyDayToNew,
  migrateDayIdList, migrateMealPlans, migrateDayPlans, migrateTaskList, migratePublishedWeeks, addDaysKey,
} from "../week-shape.js";

describe("the Saturday–Friday week", () => {
  it("has seven days, Saturday first", () => {
    expect(WEEK_DAYS.map((d) => d.id)).toEqual(["saturday", "sunday", "monday", "tuesday", "wednesday", "thursday", "friday"]);
    expect(WEEK_DAYS.map((d) => d.offset)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("starts on the Saturday on or before a date", () => {
    const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    expect(key(weekStartFor(new Date(2026, 11, 11, 14)))).toBe("2026-12-05"); // Friday → last Saturday
    expect(key(weekStartFor(new Date(2026, 11, 12, 8)))).toBe("2026-12-12"); // Saturday → itself
    expect(key(weekStartFor(new Date(2026, 11, 13)))).toBe("2026-12-12"); // Sunday
    expect(key(weekStartFor(new Date(2026, 2, 8, 12)))).toBe("2026-03-07"); // across a DST change
  });

  it("names each date's week and day", () => {
    expect(weekKeyForDateKey("2026-12-18")).toBe("2026-12-12");
    expect(dayIdForDateKey("2026-12-18")).toBe("friday");
    expect(weekKeyForDateKey("2027-01-01")).toBe("2026-12-26"); // across the year
    expect(addDaysKey("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("old Friday weeks", () => {
  it("are recognised by their Friday key", () => {
    expect(isLegacyWeekKey("2026-12-11")).toBe(true);
    expect(isLegacyWeekKey("2026-12-12")).toBe(false);
  });

  it("map each old day to its date's new week and day", () => {
    expect(legacyDayToNew("2026-12-11", "friday-start")).toEqual({ weekKey: "2026-12-05", dayId: "friday" });
    expect(legacyDayToNew("2026-12-11", "saturday")).toEqual({ weekKey: "2026-12-12", dayId: "saturday" });
    expect(legacyDayToNew("2026-12-11", "thursday")).toEqual({ weekKey: "2026-12-12", dayId: "thursday" });
    expect(legacyDayToNew("2026-12-11", "friday-finish")).toEqual({ weekKey: "2026-12-12", dayId: "friday" });
    expect(legacyDayToNew("2026-12-11", "nonsense")).toBeNull();
    expect(legacyDayToNew("2026-12-12", "saturday")).toBeNull();
  });

  it("day-id lists turn both old Fridays into friday", () => {
    expect(migrateDayIdList(["friday-start", "monday", "friday-finish"])).toEqual(["friday", "monday"]);
  });
});

// Shaped on the household's real meal plan rows (2026-12-11).
const blankDay = (meals) => Object.fromEntries(meals.map((m) => [m, ""]));
const oldWeek = (fill) => ({
  notes: "",
  mealPlanView: "edit",
  publishedSlots: null,
  manualGroceries: [],
  combinedMealSections: {},
  publishedCombinedMealSections: {},
  mealNotes: {},
  slots: {
    "friday-start": blankDay(["Alex Dinner", "Combined Dinner"]),
    saturday: blankDay(["Alex Breakfast", "Alex Lunch", "Alex Dinner", "Combined Dinner"]),
    sunday: blankDay(["Alex Breakfast", "Alex Dinner"]),
    monday: blankDay(["Alex Dinner"]), tuesday: blankDay(["Alex Dinner"]), wednesday: blankDay(["Alex Dinner"]), thursday: blankDay(["Alex Dinner"]),
    "friday-finish": blankDay(["Alex Breakfast", "Alex Lunch"]),
    ...fill,
  },
});

describe("migrateMealPlans", () => {
  const plans = {
    "2026-12-04": oldWeek({ "friday-finish": { "Alex Breakfast": "recipe-oats", "Alex Lunch": "" } }),
    "2026-12-11": {
      ...oldWeek({
        "friday-start": { "Alex Dinner": "", "Combined Dinner": "recipe-pizza" },
        saturday: { "Alex Breakfast": "recipe-eggs", "Alex Lunch": "", "Alex Dinner": "", "Combined Dinner": "recipe-tacos" },
        "friday-finish": { "Alex Breakfast": "", "Alex Lunch": "grocery-item::Soup::1" },
      }),
      combinedMealSections: { "friday-start": { "Combined Dinner": ["m-alex", "m-jamie"] }, saturday: { "Combined Dinner": ["m-alex", "m-jamie"] } },
      mealNotes: { sunday: { "Alex Dinner": "at Mom's" } },
      notes: "Costco run",
      skippedGroceryKeys: ["milk"],
      defaultMealEntriesApplied: true,
    },
    "2026-12-18": oldWeek({}),
  };

  it("puts every meal on its own date in the Saturday weeks", () => {
    const { plans: out, moved } = migrateMealPlans(plans);
    expect(Object.keys(out).sort()).toEqual(["2026-11-28", "2026-12-05", "2026-12-12", "2026-12-19"]);
    // Friday Dec 11: breakfast from the 12-04 week, dinner from the 12-11 week — one Friday.
    expect(out["2026-12-05"].slots.friday["Alex Breakfast"]).toBe("recipe-oats");
    expect(out["2026-12-05"].slots.friday["Combined Dinner"]).toBe("recipe-pizza");
    expect(out["2026-12-05"].combinedMealSections.friday["Combined Dinner"]).toEqual(["m-alex", "m-jamie"]);
    // Saturday Dec 12 and Friday Dec 18 lunch: the 12-12 week.
    expect(out["2026-12-12"].slots.saturday["Alex Breakfast"]).toBe("recipe-eggs");
    expect(out["2026-12-12"].slots.saturday["Combined Dinner"]).toBe("recipe-tacos");
    expect(out["2026-12-12"].combinedMealSections.saturday["Combined Dinner"]).toEqual(["m-alex", "m-jamie"]);
    expect(out["2026-12-12"].slots.friday["Alex Lunch"]).toBe("grocery-item::Soup::1");
    expect(out["2026-12-12"].mealNotes.sunday["Alex Dinner"]).toBe("at Mom's");
    // Week-wide bits follow the bulk of the week.
    expect(out["2026-12-12"].notes).toBe("Costco run");
    expect(out["2026-12-12"].skippedGroceryKeys).toEqual(["milk"]);
    expect(out["2026-12-12"].defaultMealEntriesApplied).toBe(true);
    expect(moved).toBe(8); // 5 meals, 2 shared-meal flags, 1 note
  });

  it("never overwrites, and running it again changes nothing", () => {
    const first = migrateMealPlans(plans).plans;
    first["2026-12-12"].slots.saturday["Alex Breakfast"] = "recipe-pancakes"; // edited in the new week
    // A stale device still holding the old week syncs it back in:
    const again = migrateMealPlans({ ...first, "2026-12-11": plans["2026-12-11"] });
    expect(again.plans["2026-12-12"].slots.saturday["Alex Breakfast"]).toBe("recipe-pancakes");
    expect(again.plans["2026-12-11"]).toBeUndefined();
    expect(migrateMealPlans(again.plans)).toEqual({ plans: again.plans, moved: 0 });
  });

  it("leaves the input alone", () => {
    const before = JSON.stringify(plans);
    migrateMealPlans(plans);
    expect(JSON.stringify(plans)).toBe(before);
  });
});

describe("migrateDayPlans (Tasks, Exercise)", () => {
  const doPlans = {
    "2026-12-11": {
      "friday-start": [{ id: "t-groceries", title: "Groceries" }],
      tuesday: [{ id: "t-plumber", title: "Call plumber" }, { id: "t-dead", title: "Deleted" }],
      saturday: [{ id: "t-make", title: "Make Ahead: Chili", weekKey: "2026-12-11", sourceMealDay: "friday-finish", sourceMealName: "Alex Lunch" }],
      __skippedRecurring: { "friday-start": ["r-trash"], monday: ["r-gym"] },
      __active: true,
    },
    "2026-12-12": { tuesday: [{ id: "t-plumber", title: "Call plumber (edited)" }] },
  };

  it("moves tasks to their dates, once, without bringing back deleted ones", () => {
    const { plans: out } = migrateDayPlans(doPlans, { tombstoned: ["t-dead"] });
    expect(out["2026-12-05"].friday.map((t) => t.id)).toEqual(["t-groceries"]);
    expect(out["2026-12-12"].tuesday).toEqual([{ id: "t-plumber", title: "Call plumber (edited)" }]);
    expect(out["2026-12-12"].saturday[0]).toMatchObject({ id: "t-make", weekKey: "2026-12-12", sourceMealDay: "friday" });
    expect(out["2026-12-05"].__skippedRecurring.friday).toEqual(["r-trash"]);
    expect(out["2026-12-12"].__skippedRecurring.monday).toEqual(["r-gym"]);
    expect(out["2026-12-12"].__active).toBe(true);
    expect(out["2026-12-11"]).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain("t-dead");
  });

  it("fixes make-ahead tasks in the backlog too", () => {
    expect(migrateTaskList([{ id: "b1", weekKey: "2026-12-11", sourceMealDay: "friday-start" }, { id: "b2" }]))
      .toEqual([{ id: "b1", weekKey: "2026-12-05", sourceMealDay: "friday" }, { id: "b2" }]);
  });
});

describe("migratePublishedWeeks", () => {
  it("re-keys an old snapshot to the Saturday week holding most of it", () => {
    const out = migratePublishedWeeks({
      "2026-12-04": { weekKey: "2026-12-04", startDate: "2026-12-04", endDate: "2026-12-11", rangeLabel: "Dec 4 - Dec 11, 2026", slots: { "friday-start": { "Alex Dinner": "a" }, saturday: { "Alex Dinner": "b" }, "friday-finish": { "Alex Lunch": "c" } }, combinedMealSections: {} },
    });
    expect(Object.keys(out)).toEqual(["2026-12-05"]);
    expect(out["2026-12-05"]).toMatchObject({ weekKey: "2026-12-05", startDate: "2026-12-05", endDate: "2026-12-11", slots: { saturday: { "Alex Dinner": "b" }, friday: { "Alex Lunch": "c" } } });
  });
});
