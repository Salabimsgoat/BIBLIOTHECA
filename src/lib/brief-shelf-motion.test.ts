import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  focusedBookOpenPose,
  openTransitionPhases,
} from "../shelf/book-open-motion";
import { createMotionLayout, presentedYaw } from "../shelf/book-motion";
import {
  buildWeekBuckets,
  isoWeekKey,
  weekStartMonday,
} from "../shelf/week-layout";
import { resolveDebutBriefIndex } from "./brief-shelf-debut";

describe("focusedBookOpenPose", () => {
  it("keeps yaw at presented for the whole open — never re-unshelfs", () => {
    const layout = createMotionLayout([
      { width: 1.6, thickness: 0.18 },
      { width: 1.62, thickness: 0.2 },
    ]);

    for (const progress of [0, 0.15, 0.34, 0.55, 0.8, 1]) {
      const pose = focusedBookOpenPose(progress, layout, 1.2, 2.1);
      assert.equal(pose.yaw, presentedYaw);
    }
  });

  it("opens cover before expanding into the reader", () => {
    const early = openTransitionPhases(0.2);
    assert.ok(early.spread > 0.4);
    assert.equal(early.expand, 0);

    const late = openTransitionPhases(0.8);
    assert.ok(late.spread > 0.99);
    assert.ok(late.expand > 0.5);
  });
});

describe("week layout", () => {
  it("groups consecutive days into ISO weeks with stacked shelf Y", () => {
    // Mon Aug 3 2026 and Sun Aug 9 are same week; Mon Aug 10 is next.
    const dates = ["2026-08-10", "2026-08-09", "2026-08-03"];
    const buckets = buildWeekBuckets(dates, {
      rowPitch: 2.5,
      baseShelfY: 0.34,
      todayIso: "2026-08-10",
    });

    assert.equal(buckets.length, 2);
    assert.deepEqual(buckets[0]?.bookIndices, [0]);
    assert.deepEqual(buckets[1]?.bookIndices, [1, 2]);
    assert.equal(buckets[0]?.shelfY, 0.34);
    assert.equal(buckets[1]?.shelfY, 0.34 - 2.5);
    assert.equal(buckets[0]?.label, "This week");
  });

  it("computes Monday as week start", () => {
    const monday = weekStartMonday("2026-08-05"); // Wednesday
    assert.equal(monday.getDay(), 1);
    assert.equal(isoWeekKey("2026-08-05"), isoWeekKey("2026-08-03"));
  });
});

describe("resolveDebutBriefIndex", () => {
  const briefs = [
    { date: "2026-08-10", artifact: { id: "today" } },
    { date: "2026-08-09", artifact: { id: "yesterday" } },
  ];

  it("debuts when today's brief exists and is unopened", () => {
    const result = resolveDebutBriefIndex(
      briefs,
      {
        brief_id: "today",
        acknowledgement_action: null,
      },
      "2026-08-10",
    );
    assert.equal(result.index, 0);
    assert.equal(result.shouldDebut, true);
  });

  it("does not debut after the brief has been opened", () => {
    const result = resolveDebutBriefIndex(
      briefs,
      {
        brief_id: "today",
        acknowledgement_action: "opened",
      },
      "2026-08-10",
    );
    assert.equal(result.index, 0);
    assert.equal(result.shouldDebut, false);
  });

  it("falls back to local today when meta id is missing from list", () => {
    const result = resolveDebutBriefIndex(
      briefs,
      {
        brief_id: "missing",
        acknowledgement_action: null,
      },
      "2026-08-10",
    );
    assert.equal(result.index, 0);
    assert.equal(result.shouldDebut, false);
  });
});
