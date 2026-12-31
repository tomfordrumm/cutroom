import test from "node:test";
import assert from "node:assert/strict";
import { captionWindow, visibleWords } from "../gfx/src/captionWindow.ts";

const layer = (from, to) => ({ type: "custom", props: { hideCaptions: true }, from, to });
test("a return to camera never replays text from the previous graphic or previews the next one", () => {
  const layers = [layer(783,940), layer(553,718), layer(650,690)];
  const words = [{start:23.374,end:23.804,text:"платить"}, {start:23.994,end:24.14,text:"Сам"},
    {start:24.14,end:24.35,text:"бы"}, {start:26.15,end:26.4,text:"Если"}];
  assert.ok(captionWindow(layers,717).hidden);
  assert.ok(captionWindow(layers,783).hidden);
  for (const frame of [718,735,782]) {
    const {hidden,from,to} = captionWindow(layers,frame);
    assert.equal(hidden,false);
    assert.deepEqual(visibleWords(words,from,to,30),words.slice(1,3));
  }
  assert.equal(words.length,4);
});
test("no change for ordinary captions and a straddling word appears on one side only", () => {
  const words = [{start:1.55,end:1.85,text:"edge"}];
  const {from,to} = captionWindow([{...layer(1,99),type:"zoom"},{...layer(2,7),props:{}}],5);
  assert.equal(visibleWords(words,from,to,30), words);
  assert.deepEqual(visibleWords(words,0,50,30), []);
  assert.deepEqual(visibleWords(words,51,100,30), words);
});
