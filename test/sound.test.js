import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { masterGainDb, measureTracks, normalizeSound, SOUND_DEFAULTS, trackGains } from "../src/sound.js";

test("sound settings fill defaults and reject values out of range", () => {
  assert.deepEqual(normalizeSound({}), SOUND_DEFAULTS);
  assert.equal(normalizeSound({ sfxDb: -6 }).sfxDb, -6);
  assert.throws(() => normalizeSound({ targetLufs: -3 }), /targetLufs/);
  assert.throws(() => normalizeSound({ musicDb: -10, musicPauseDb: -20 }), /паузах/);
});

test("effects land at the same level relative to the voice whatever their file loudness", () => {
  const settings = normalizeSound({ sfxDb: -10 });
  const loud = trackGains({ type: "sfx", fileLufs: -8.6, voiceLufs: -27.8, settings });
  const quiet = trackGains({ type: "sfx", fileLufs: -24.2, voiceLufs: -27.8, settings });
  // file + gain = voice − 10 dB for both.
  assert.ok(Math.abs(-8.6 + 20 * Math.log10(loud.volume) - -37.8) < 0.05);
  assert.ok(Math.abs(-24.2 + 20 * Math.log10(quiet.volume) - -37.8) < 0.05);
  // The agent can only lower an effect.
  assert.ok(trackGains({ type: "sfx", fileLufs: -8.6, voiceLufs: -27.8, settings, volume: 0.5 }).volume < loud.volume);
});

test("short accents retain a peak ceiling across cache reads and respect reductions", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "cutroom-sfx-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = new URL("../sounds/click/click-1.ogg", import.meta.url).pathname;
  const tracks = { click: { type: "sfx", file } };
  const { click } = await measureTracks(dir, tracks);
  assert.deepEqual((await measureTracks(dir, tracks)).click, click);
  const voiceLufs = -26.9;
  const gain = (fileLufs, volume = 1) => trackGains({ type: "sfx", fileLufs, voiceLufs, settings: SOUND_DEFAULTS, volume }).volume;
  assert.ok(gain(click) > 0 && gain(click) < gain(click.lufs));
  assert.ok(click.peak + 20 * Math.log10(gain(click)) <= voiceLufs + 6.05);
  assert.ok(Math.abs(gain(click, 0.5) - gain(click) / 2) <= 0.0001);
  assert.equal(gain({ lufs: -22, peak: -12 }), gain(-22));
});

test("music has a level under speech and a higher one in pauses", () => {
  const gains = trackGains({ type: "music", fileLufs: -14.5, voiceLufs: -27.8, settings: normalizeSound({}) });
  assert.ok(gains.pauseVolume > gains.volume);
  assert.equal(trackGains({ type: "music", fileLufs: null, voiceLufs: -27.8, settings: normalizeSound({}) }), null);
});

test("the master gain brings the voice to the target", () => {
  assert.equal(masterGainDb(-27.8, normalizeSound({})), 13.8);
});

test("new versions duck the music ahead of speech and bring it back slowly, in dB", async () => {
  const { musicVolume, speechIntervals } = await import("../gfx/src/duck.ts");
  const { MUSIC_DUCK } = await import("../src/sound.js");
  const words = [{ start: 2, end: 2.4 }, { start: 2.5, end: 3 }, { start: 6, end: 6.5 }];
  const spoken = speechIntervals(words, MUSIC_DUCK);
  assert.deepEqual(spoken.map(([a, b]) => [Number(a.toFixed(2)), Number(b.toFixed(2))]), [[1.85, 3.35], [5.85, 6.85]]);
  const at = (t, duck) => musicVolume(t, speechIntervals(words, duck ?? undefined), 0.1, 0.4, duck);
  // Already down before the first word, at the bed under speech.
  assert.equal(at(1.85, MUSIC_DUCK), 0.1);
  assert.equal(at(2.7, MUSIC_DUCK), 0.1);
  // Halfway through the release: the geometric middle, 0.2, not the linear 0.25.
  assert.ok(Math.abs(at(3.35 + 0.4, MUSIC_DUCK) - 0.2) < 1e-9);
  // The old ramp is back up 0.3 s after speech; the new one is still rising.
  assert.ok(Math.abs(at(3.35 + 0.3, null) - 0.4) < 1e-9);
  assert.ok(at(3.35 + 0.3, MUSIC_DUCK) < 0.2);
  assert.ok(Math.abs(at(4.6, MUSIC_DUCK) - 0.4) < 1e-9);
  // Going down for the next phrase starts 0.3 s ahead of it.
  assert.ok(at(5.7, MUSIC_DUCK) < 0.4 && at(5.7, MUSIC_DUCK) > 0.1);
});
