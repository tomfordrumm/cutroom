import test from "node:test";
import assert from "node:assert/strict";
import { weakTransitions } from "../src/graphics.js";
import { transitionFeedback } from "../src/transition-feedback.js";

test("second-pass instruction appears once and preserves every flagged pair, score and both frame paths", () => {
  const issues = weakTransitions([
    {from:"first",to:"s-2",carry:0},
    {from:"s-2",to:"last",carry:0.4},
    {from:"last",to:"cta",carry:0.1,referenceCut:0},
    {from:"cta",to:"extra",carry:null},
    {from:"день.1",to:"итог",carry:0.399},
  ]);
  const original = [...issues];
  const [rule, ...rows] = transitionFeedback(issues);
  assert.deepEqual(issues, original);
  assert.equal(issues.length, 2);
  assert.match(rule, /от 40%/);
  assert.ok(rule.includes(original[0].split("-b.png. ")[1]));
  assert.deepEqual(rows, [
    "first → s-2 · 0% · frames/review/carry-first-a.png frames/review/carry-first-b.png",
    "день.1 → итог · 40% · frames/review/carry-день.1-a.png frames/review/carry-день.1-b.png",
  ]);
  assert.match(issues[0], /стык как смена слайда.* и -b.png/);
});

test("unknown messages, missing measurements and mismatched paths survive verbatim", () => {
  assert.deepEqual(transitionFeedback([]), []);
  const [issue] = weakTransitions([{from:"one",to:"two",carry:0.14}]);
  const others = ["Проверь стык как смену слайда",issue.replace("14%", "—"),issue.replace("carry-one", "carry-other")];
  assert.deepEqual(transitionFeedback(others), others);
  const single = transitionFeedback([issue]);
  assert.match(single[1], /carry-one-a.png frames\/review\/carry-one-b.png$/);
  assert.deepEqual(transitionFeedback([others[0],issue,...others.slice(1)]), [others[0],...single,...others.slice(1)]);
});

test("long lists retain every occurrence without repeating the repair advice", () => {
  const joins = Array.from({length:18},(_,i) => ({from:"id_"+i,to:"id_"+(i+1),carry:0.183}));
  const messages = weakTransitions(joins);
  const result = transitionFeedback(messages).join("\n");
  assert.ok(messages.join("\n").length > 4500);
  assert.ok(result.length < 2200);
  assert.equal(result.match(/Пусть предмет/g).length,1);
  assert.equal(result.match(/18%/g).length,18);
  assert.ok(result.endsWith("frames/review/carry-id_17-b.png"));
});
