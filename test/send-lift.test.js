import test from "node:test";
import assert from "node:assert/strict";
import { componentRecipe } from "../src/component-recipes.js";
import { workflowProblems } from "../src/workflow.js";

test("send lift is explicit, never converts a draft, survives empty recipe slots", () => {
  const send = {step:"send",title:"Пример",button:"Отправить",body:"Когда?",text:"В пять",workflowStyle:"realistic",lift:true};
  assert.deepEqual(workflowProblems(send),[]);
  assert.equal(componentRecipe(send).props.lift,true);
  assert.equal(componentRecipe({...send,lift:undefined}).props.lift,undefined);
  for(const patch of [{step:"reply"},{workflowStyle:"editorial"},{workflowStyle:undefined},{lift:"yes"}])
    assert.match(workflowProblems({...send,...patch}).join(" "),/lift:/);
});
