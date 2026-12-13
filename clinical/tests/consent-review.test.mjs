import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readConsentReviews,
  applyConsentReview,
} from "../records/consent-review.mjs";
import { CONSENT_CATALOG } from "../records/consent-layouts.mjs";
const entry = CONSENT_CATALOG[0],
  hash = "a".repeat(64);
const review = { pdf_sha256: hash, reference: "Synthetic owner approval" };
test("models remain pending without an explicit approval and malformed approval records fail closed", () => {
  assert.deepEqual(readConsentReviews(undefined), {});
  assert.equal(
    applyConsentReview(entry, hash, undefined, true).review_status,
    "pending",
  );
  for (const value of [
    "null",
    "[]",
    '{"unknown":{}}',
    JSON.stringify({ [entry.key]: { ...review, reference: "" } }),
  ])
    assert.throws(() => readConsentReviews(value));
});
test("approval is tied to the exact original and creates a distinct immutable version", () => {
  const parsed = readConsentReviews(JSON.stringify({ [entry.key]: review }));
  const approved = applyConsentReview(entry, hash, parsed[entry.key], true);
  assert.equal(approved.review_status, "reviewed");
  assert.notEqual(approved.version, entry.version);
  assert.equal(entry.review_status, "pending");
  assert.deepEqual(approved.layout, entry.layout);
});
test("a replaced master or a synthetic PDF cannot inherit clinical approval", () => {
  assert.throws(() => applyConsentReview(entry, "b".repeat(64), review, true));
  assert.throws(() => applyConsentReview(entry, hash, review, false));
});
