import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveDebutBriefIndex } from "./brief-shelf-debut";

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
