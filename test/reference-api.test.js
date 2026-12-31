import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

test("version comparison uses only its own frozen coordinates and JPEG", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "cutroom-reference-api-"));
  process.env.CUTROOM_DATA = process.env.HOME = root;
  process.env.CUTROOM_PASSWORD = "";
  let server;
  const listen = http.Server.prototype.listen;
  t.mock.method(http.Server.prototype, "listen", function () {
    server = this;
    return listen.call(this, 0, "127.0.0.1");
  });
  const { db } = await import("../src/db.js");
  const { stopTelegramBot } = await import("../src/telegram-bot.js");
  t.after(async () => {
    stopTelegramBot();
    server?.close();
    db.close();
    await rm(root,{recursive:true,force:true});
  });
  await import("../src/server.js");
  if (!server.listening) await once(server, "listening");
  const { snapshotReference } = await import("../src/reference.js");
  const base = "http://127.0.0.1:"+server.address().port;
  const api = base + "/api/videos";
  const media = base + "/media/videos/1/versions/";
  const request = async (url, method="GET", body, status=200) => {
    const response = await fetch(url,{method,body});
    assert.equal(response.status,status,url);
    return response.json();
  };
  const video = await request(api,"POST",'{"title":"Test"}',201);
  assert.equal(video.id,1);
  const versions = path.join(root,"videos/1/versions");
  const version = n => path.join(versions,"v00"+n);
  for (const n of [1,2,3]) {
    await mkdir(version(n),{recursive:true});
    await writeFile(path.join(version(n),"edit.json"),"{}");
  }
  for (const n of [1,2]) {
    const clip = path.join(root,n+".mp4");
    const shape = n===1 ? "360x640" : "640x360";
    execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","testsrc2=s="+shape+":d=1:r=24","-an",clip]);
    const data = await request(api+"/1/reference?name=ref.mp4","PUT",await readFile(clip));
    assert.deepEqual(await snapshotReference(1,version(n)),data.reference);
  }
  await request(api+"/1/reference","DELETE");
  const current = await request(api+"/1");
  assert.equal(current.reference,null);
  assert.deepEqual(current.versions.map(v=>[v.number,v.hasReference]),[[1,true],[2,true],[3,false]]);
  for (const n of [1,2]) {
    const view = await request(api+"/1/versions/"+n+"/reference");
    const image = await fetch(media+n+"/reference.jpg");
    assert.equal(image.headers.get("content-type"),"image/jpeg");
    const folder = path.join(version(n),"reference");
    assert.deepEqual(Buffer.from(await image.arrayBuffer()),await readFile(path.join(folder,"sheet.jpg")));
    const motion = JSON.parse(await readFile(path.join(folder,"motion.json")));
    assert.equal(view.duration,1);
    assert.deepEqual(view.frames.map(f=>f.t),motion.frames.map(f=>f.t));
    assert.deepEqual(Object.keys(motion.frames[0]),["t","change"]);
    const [w,h,cols] = n===1 ? [162,288,6] : [320,180,4];
    for (const [k,f] of view.frames.entries()) {
      assert.deepEqual(f,{t:motion.frames[k].t,x:2+k%cols*(w+4),y:38+Math.floor(k/cols)*(h+28),w,h});
    }
  }
  await symlink(path.join(version(1),"reference"),path.join(version(3),"reference"));
  for (const n of [3,4,"bad"]) {
    await request(api+"/1/versions/"+n+"/reference","GET",undefined,404);
    assert.equal((await fetch(media+n+"/reference.jpg")).status,404);
  }

  // The job starts while a replacement is still arriving. Completion of
  // that upload must not change the bytes subsequently read by the worker.
  const original = await readFile(path.join(root,"1.mp4"));
  const replacement = await readFile(path.join(root,"2.mp4"));
  await request(api+"/1/sources?name=source.mp4","PUT",original);
  const prior = await request(api+"/1/reference?name=original.mp4","PUT",original);
  const received = once(server, "request");
  const pending = http.request(api+"/1/reference?name=replacement.mp4",{method:"PUT"});
  const finished = once(pending, "response");
  pending.write(replacement.subarray(0,100));
  await received;
  await request(api+"/1/edit","POST",undefined,202);
  pending.end(replacement.subarray(100));
  const [response] = await finished;
  response.resume();
  assert.equal(response.statusCode,409);
  await request(api+"/1/reference","DELETE",undefined,409);
  assert.deepEqual(await request(api+"/1/reference"),prior);
  assert.deepEqual(await snapshotReference(1,version(4)),prior.reference);
});
