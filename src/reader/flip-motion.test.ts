import { test } from "node:test";
import assert from "node:assert/strict";
import { flipDurationMs, flipTarget, leafPages } from "./flip-motion";

test("virada isolada é lenta; rajada acelera sem travar", () => {
  assert.equal(flipDurationMs(0, false), 880);
  assert.ok(flipDurationMs(1, false) < 880);
  assert.ok(flipDurationMs(2, false) < flipDurationMs(1, false));
  assert.ok(flipDurationMs(9, false) >= 300);
  assert.equal(flipDurationMs(0, true), 1);
});

test("alvos na dupla e na página única", () => {
  assert.equal(flipTarget(1, 1, true), 2);
  assert.equal(flipTarget(1, 2, true), 4);
  assert.equal(flipTarget(-1, 4, true), 2);
  assert.equal(flipTarget(-1, 2, true), 1);
  assert.equal(flipTarget(1, 7, false), 8);
  assert.equal(flipTarget(-1, 7, false), 6);
});

test("frente e verso da folha na dupla", () => {
  assert.deepEqual(leafPages(1, 2, 4, true, 100), { front: 3, back: 4 });
  assert.deepEqual(leafPages(-1, 4, 2, true, 100), { front: 4, back: 3 });
  assert.deepEqual(leafPages(1, 1, 2, true, 100), { front: 1, back: 2 });
  assert.deepEqual(leafPages(-1, 2, 1, true, 100), { front: 2, back: 1 });
  assert.deepEqual(leafPages(1, 5, 6, false, 100), { front: 5, back: 6 });
});
