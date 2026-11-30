// Every local import in src/ names a file the repository tracks. A file that
// exists only in someone's working tree passes every test that does not load
// it, and then the released worker fails to start.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function tracked() {
  try {
    return new Set(execFileSync("git", ["ls-files", "src"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter(Boolean));
  } catch {
    return null; // Not a checkout (the image): the files present are the release.
  }
}

test("every local import in src/ resolves to a file that is in the release", async () => {
  const inGit = tracked();
  const files = (await readdir(path.join(root, "src"))).filter((name) => name.endsWith(".js"));
  const present = new Set(files.map((name) => `src/${name}`));
  const missing = [];
  for (const name of files) {
    const source = await readFile(path.join(root, "src", name), "utf8");
    for (const match of source.matchAll(/(?:^|\n)\s*(?:import|export)[^"'`]*?from\s+["'](\.\/[^"']+)["']|import\(\s*["'](\.\/[^"']+)["']\s*\)/g)) {
      const target = `src/${path.posix.normalize(match[1] ?? match[2])}`;
      if (!(inGit ?? present).has(target)) missing.push(`${name} → ${target}`);
    }
  }
  assert.deepEqual(missing, [], `импорты файлов, которых нет в релизе: ${missing.join(", ")}`);
});
