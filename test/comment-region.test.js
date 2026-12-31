import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

const root = await mkdtemp(path.join(tmpdir(), "cutroom-region-"));
process.env.CUTROOM_DATA = root;
const { db, now } = await import("../src/db.js");
const { videoDir } = await import("../src/config.js");
const { addComment } = await import("../src/video-actions.js");
const { commentsFor } = await import("../src/edit-job.js");
after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });

db.prepare("INSERT INTO videos (title, latest_version, created_at, updated_at) VALUES ('Demo', 2, ?, ?)").run(now(), now());
const dir = path.join(videoDir(1), "versions", "v001");
await mkdir(path.join(dir, "out"), { recursive: true });
await writeFile(path.join(dir, "out", "preview.mp4"), "demo");
await writeFile(path.join(dir, "timeline.json"), JSON.stringify({
  duration: 6,
  segments: [
    { programStart: 0, programEnd: 3, sourceStart: 2, sourceEnd: 5 },
    { programStart: 3, programEnd: 6, sourceStart: 9, sourceEnd: 12 },
  ],
  words: [{ start: 3, end: 3.5, text: "кнопка" }],
}));
const region = { x: 0.6, y: 0.75, width: 0.4, height: 0.25 };
const note = { body: "Сдвинуть выше", refVersion: 1, atSeconds: 3.027, region };

test("region survives delivery from an older preview with source time, transcript and attachments", async () => {
  await mkdir(path.join(videoDir(1), "assets"), { recursive: true });
  await writeFile(path.join(videoDir(1), "assets", "ref.png"), "demo");
  await addComment(1, { ...note, region: { ...region, extra: true }, attachments: ["ref.png"] });
  await addComment(1, { body: "Конец", refVersion: 1, atSeconds: 1, endSeconds: 3 });
  await addComment(1, { ...note, atSeconds: 3 });
  assert.deepEqual(await commentsFor(1, 3), []);
  db.exec("UPDATE messages SET version = 3 WHERE video_id = 1 AND version IS NULL");
  const [frame, span, splice] = await commentsFor(1, 3);
  assert.deepEqual(frame.at, {
    version: "v001", programSeconds: 3.027, sourceSeconds: 9.027, words: "кнопка",
    region: { ...region, origin: "top left", units: "fraction of preview frame" },
  });
  assert.equal(frame.body, note.body);
  assert.deepEqual(frame.files, ["assets/ref.png"]);
  assert.equal(span.at.region, undefined);
  assert.equal(span.at.sourceEndSeconds, 5);
  assert.equal(splice.at.sourceSeconds, 9);
});

test("bad geometry, missing preview or invalid frame never becomes an unpinned note", async () => {
  for (const patch of [
    { refVersion: null }, { refVersion: 2 }, { atSeconds: null }, { atSeconds: -1 }, { atSeconds: 7 }, { endSeconds: 4 },
    ...[{ width: 0 }, { height: -1 }, { x: -0.01 }, { y: 0.8 }, { width: 0.41 }, { x: "0" }, { y: NaN }]
      .map((bad) => ({ region: { ...region, ...bad } })),
  ]) await assert.rejects(addComment(1, { ...note, ...patch }), { status: 400 });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM messages WHERE version IS NULL").get().n, 0);
});
