import assert from "node:assert/strict";
import test from "node:test";
import { isJobConcurrency, jobConcurrency, machine, MAX_CONCURRENCY, whisperThreads } from "../src/queue.js";

test("job concurrency defaults to one and stays within the limit", () => {
  assert.equal(jobConcurrency(undefined), 1);
  assert.equal(jobConcurrency(null), 1);
  assert.equal(jobConcurrency("abc"), 1);
  assert.equal(jobConcurrency(0), 1);
  assert.equal(jobConcurrency(3), 3);
  assert.equal(jobConcurrency(99), MAX_CONCURRENCY);
});

test("settings accept only whole numbers from 1 to the limit", () => {
  assert.ok(isJobConcurrency(1));
  assert.ok(isJobConcurrency(MAX_CONCURRENCY));
  assert.ok(!isJobConcurrency(0));
  assert.ok(!isJobConcurrency(2.5));
  assert.ok(!isJobConcurrency("2"));
  assert.ok(!isJobConcurrency(MAX_CONCURRENCY + 1));
});

test("machine suggests a limit between 1 and the maximum", () => {
  const info = machine();
  assert.ok(info.cpus >= 1);
  assert.ok(info.suggested >= 1 && info.suggested <= MAX_CONCURRENCY);
});

test("Whisper takes more of a bigger machine, never fewer threads than before, and shares it", () => {
  assert.equal(whisperThreads({ cpus: 10 }), 8);
  assert.equal(whisperThreads({ cpus: 6 }), 4);
  assert.equal(whisperThreads({ cpus: 2 }), 2);
  assert.equal(whisperThreads({ cpus: 32 }), 8);
  assert.equal(whisperThreads({ cpus: 14, jobs: 2 }), 6);
  assert.equal(whisperThreads({ cpus: 10, jobs: 4 }), 4);
  assert.equal(whisperThreads({ set: 3, cpus: 10 }), 3);
});
