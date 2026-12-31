import test from "node:test";
import assert from "node:assert/strict";
import { focusSlotBox, focusSlotPlan, focusSlotText } from "../gfx/src/library/FocusSlot-model.js";

const props = {
  title:"Что искать в группе?", groups:["Дизайн", "Соседи", "Питомцы"],
  icons:["design", "home", "paw"], query:"Кто рисует котов по фото?", highlight:"котов по фото",
};

test("FocusSlot binds the selected group to the result and holds the search outline", () => {
  const plan = focusSlotPlan(props, 5);
  assert.deepEqual([plan.search, plan.reveal, plan.limit], [1.5, 2.4, 0.45]);
  assert.equal(plan.groups[plan.selected], "Питомцы");
  const pair = focusSlotPlan({...props, groups:["А","Б"], selected:0, icons:undefined}, 5);
  assert.deepEqual(pair.icons, ["group","group"]);
  assert.equal(pair.groups[pair.selected], "А");
  for (const invalid of [{selected:3},{groups:[]},{icons:["unknown"]},{query:""},
    {highlight:"нет в тексте"},{bottomLimit:1.2},{revealAt:0.2},{searchAt:2.4},{revealAt:5}])
    assert.throws(() => focusSlotPlan({...props,...invalid}, 5), /FocusSlot/);
});

test("FocusSlot keeps the entire artwork between platform, captions and host across resolutions", () => {
  for (const width of [540,1080,2160]) {
    const height=width*16/9;
    const safe={left:width*0.111,right:width*0.111,top:height*0.13,bottom:height*0.198};
    for (const captions of [null,{y:height*0.36,h:height*0.1},{y:height*0.1,h:height*0.1}]) {
      const {left,top,scale}=focusSlotBox(width,height,safe,0.45,captions);
      assert.ok(left>=safe.left && left+scale*820<=width-safe.right);
      assert.ok(top>=safe.top && top+scale*560<=height*0.45);
      if (captions) assert.ok(top>=captions.y+captions.h || top+scale*560<=captions.y);
    }
  }
});

test("FocusSlot fits the phone query in two lines and keeps the selected phrase together", () => {
  const measure = s => s.length * 0.57;
  const {lines,size}=focusSlotText(props.query,props.highlight,measure);
  assert.deepEqual(lines,["Кто рисует","котов по фото?"]);
  assert.ok(lines.every(line => size*measure(line)<=718.01));
  assert.deepEqual(focusSlotText("Вы здесь?", "", measure).lines,["Вы здесь?"]);
});
