import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { Resolver } from "node:dns/promises";
import { EventEmitter } from "node:events";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { sampleIndices } from "../src/reference-frames.js";
import { downloadReference, publicAddress, reelVideo } from "../src/reference-url.js";

test("only publicly routable addresses, no credentials or non-HTTPS targets", async () => {
  for (const ip of ["127.0.0.1", "10.1.1.1", "0.0.0.0", "100.100.100.200", "169.254.169.254", "168.63.129.16",
    "172.16.0.1", "192.168.10.1", "198.18.5.1", "224.1.2.3", "::", "::1", "fe80::1", "fc00::1", "::ffff:7f00:1",
    "64:ff9b::a00:1", "2001:db8::1", "2002:7f00:1::1"]) assert.equal(publicAddress(ip), false, ip);
  for (const ip of ["8.8.8.8", "2606:4700:4700::1111"]) assert.equal(publicAddress(ip), true);
  for (const url of ["https://0x7f000001/", "https://[::ffff:127.0.0.1]/", "https://localhost/",
    "http://example.org", "https://user:pass@example.org", "file:///tmp/x", "https://example.org:8080/"]) {
    await assert.rejects(downloadReference(url, assert.fail));
  }
});

test("pin DNS per hop, reject mixed answers, recheck page metadata and redirects", async t => {
  const calls = [];
  let page, redirect;
  t.mock.method(Resolver.prototype, "resolve4", async host => host === "mixed.example" ? ["1.1.1.1", "10.0.0.1"] : ["8.8.8.8"]);
  t.mock.method(Resolver.prototype, "resolve6", async () => []);
  t.mock.method(https, "get", (url, opts, callback) => {
    calls.push(url.href);
    assert.equal(opts.agent, false);
    assert.equal(opts.rejectUnauthorized, true);
    assert.deepEqual(Object.keys(opts.headers).sort(), ["accept-encoding","user-agent"]);
    opts.lookup(url.hostname, { all: true }, (err, ips) => {
      assert.ifError(err);
      assert.deepEqual(ips, [{ address: "8.8.8.8", family: 4 }]);
    });
    const html = url.hostname === "www.instagram.com";
    const response = Readable.from([Buffer.from(html ? page : "video")]);
    response.statusCode = redirect ? 302 : 200;
    response.headers = { location: redirect, "content-type": html ? "text/html" : "video/mp4" };
    callback(response);
    return new EventEmitter();
  });
  const start = "https://www.instagram.com/";
  page = '<meta content="https://cdn.example/v?a=1&amp;b=2" property="og:video:secure_url">';
  for (const variant of ["p/abc/", "name.user/reel/abc/", "reels/abc", "reel/abc/?igsh=x"]) {
    const name = await downloadReference(start+variant, async response => assert.equal(response.read().toString(), "video"));
    assert.equal(name, "Instagram Reels");
    assert.equal(calls.at(-1), "https://cdn.example/v?a=1&b=2");
  }
  assert.equal(reelVideo("<!--"+page+"--><script>"+page+"</script>"), null);
  page = '<meta property="og:video" content="https://mixed.example/private">';
  for (const path of ["reel/abc/", "accounts/login/"]) {
    const before = calls.length;
    await assert.rejects(downloadReference(start+path, assert.fail));
    assert.equal(calls.length, before+1);
  }
  for (redirect of ["http://cdn.example/","https://[::1]/","https://mixed.example/","/loop"]) {
    const before = calls.length;
    await assert.rejects(downloadReference(start, assert.fail));
    assert.equal(calls.length, before + (redirect === "/loop" ? 6 : 1));
  }
});

test("many hard cuts do not crowd short motion out of the sheet", () => {
  const changes = Array(420).fill(0);
  for (let i=10; i<270; i+=16) changes[i] = 0.6;
  changes[322] = 0.03;
  changes[386] = 0.01;
  const indices = sampleIndices(changes);
  assert.equal(indices.length, 35);
  assert.deepEqual(indices, [...new Set(indices)].sort((a,b) => a-b));
  for (const i of [0,320,321,322,323,324,384,385,386,387,388,419]) assert(indices.includes(i));
  assert.deepEqual(sampleIndices([0,0.2,0]), [0,1,2]);
});

test("file intake, isolated snapshot, atomic replacement and removal", async t => {
  const data = await mkdtemp(path.join(tmpdir(), "cutroom-reference-"));
  t.after(() => rm(data, { recursive: true, force: true }));
  process.env.CUTROOM_DATA = data;
  const { getReference, snapshotReference, changeReference } = await import("../src/reference.js");
  const dir = path.join(data,"videos","1"), version = path.join(dir,"versions","v001");
  await mkdir(dir,{recursive:true});
  assert.equal(await getReference(1), null);
  assert.equal(await snapshotReference(1,version), null);
  const clip = path.join(data, "video.mp4");
  execFileSync("ffmpeg", ["-v","error","-f","lavfi","-i","testsrc2=s=320x180:r=30:d=1.5","-an",clip]);
  const upload = () => ({ name: "test.mp4", stream: createReadStream(clip) });
  const saved = await changeReference(1,upload(),()=>{});
  assert.deepEqual(saved,{kind:"file",name:"test.mp4",duration:1.5,width:320,height:180,frames:18});
  assert.deepEqual(await readdir(dir), ["reference.bin"]);
  const gate = new PassThrough();
  const late = changeReference(1,{name:"late.mp4",stream:gate},()=>{throw new Error("queued");});
  await assert.rejects(changeReference(1,null),{status:409});
  assert.deepEqual(await snapshotReference(1,version),saved);
  gate.end(await readFile(clip));
  await assert.rejects(late,/queued/);
  const files = path.join(version,"reference");
  assert.deepEqual((await readdir(files)).sort(), ["geometry.json","motion.json","sheet.jpg"]);
  const sheet = await readFile(path.join(files,"sheet.jpg"));
  assert.equal(sheet.readUInt16BE(),0xffd8);
  const motion = JSON.parse(await readFile(path.join(files,"motion.json")));
  assert.equal(motion.frames.length,saved.frames);
  assert(motion.frames.every((f,i)=>f.t>=0 && f.t<saved.duration && (!i||f.t>motion.frames[i-1].t) && f.change>=0 && f.change<=1));
  for (const data of ["", "broken", "ffconcat version 1.0\nfile '"+clip+"'\n", "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\n"+clip+"\n#EXT-X-ENDLIST"]) {
    await assert.rejects(changeReference(1,{name:"bad.mp4",stream:Readable.from([Buffer.from(data)])},()=>{}),{status:400});
  }
  await assert.rejects(changeReference(1,{url:"https://127.0.0.1/?token=hidden"},()=>{}),
    e=>e.status===400 && /файл/.test(e.message) && !/hidden/.test(e.message));
  assert.deepEqual(await getReference(1),saved);
  assert.equal(await changeReference(1,null),null);
  assert.equal(await getReference(1),null);
  assert.deepEqual(await readFile(path.join(files,"sheet.jpg")),sheet);
});
