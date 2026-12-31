import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { promisify } from "node:util";

test("concurrent first opens and region upgrade preserve existing comments", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cutroom-migrate-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "db", "cutroom.sqlite");
  const openTogether = async () => {
    // Release all processes together, after Node startup but before opening SQLite.
    const code = `process.stdout.write("ready"); for await (const _ of process.stdin) {}
      await import("${new URL("../src/dictionary.js", import.meta.url)}");`;
    const runs = Array.from({ length: 6 }, () => promisify(execFile)(process.execPath, ["--input-type=module", "-e", code],
      { env: { ...process.env, CUTROOM_DATA: dir }, timeout: 15000 }));
    await Promise.all(runs.map(({ child }) => once(child.stdout, "data")));
    for (const { child } of runs) child.stdin.end();
    await Promise.all(runs);
    return new DatabaseSync(file);
  };

  const fresh = await openTogether();
  fresh.exec(`
    SELECT context, region FROM messages;
    SELECT resume FROM jobs;
    SELECT archived_at FROM videos;
    SELECT origin_video_id FROM dictionary;
    ALTER TABLE messages DROP COLUMN region;
    INSERT INTO videos(title,created_at,updated_at) VALUES ('Demo','a','b');
    INSERT INTO messages(video_id,role,body,created_at,ref_version,at_seconds,context)
      VALUES (1,'user','Выше','c',2,4.257,'Подпись');
  `);
  fresh.close();

  const upgraded = await openTogether();
  const row = upgraded.prepare("SELECT body, ref_version, at_seconds, context, region FROM messages").get();
  upgraded.close();
  assert.deepEqual({ ...row }, { body: "Выше", ref_version: 2, at_seconds: 4.257, context: "Подпись", region: null });
});
