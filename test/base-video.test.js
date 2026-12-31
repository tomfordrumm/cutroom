import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { holdFrame } from "../gfx/src/components/decodedFrame.ts";

test("the base layer holds capture across fetch/decode handoff and ignores stale releases",()=>{
  let next=0;
  const waiting=new Set();
  const delay=()=>{waiting.add(++next);return next;};
  const resume=id=>assert.ok(waiting.delete(id),"each handle must be released once");
  const prior=holdFrame(746,delay,resume);
  prior();
  const fetched=delay(), decoded=holdFrame(747,delay,resume);
  resume(fetched);
  prior(); // the previous image finished after unmount
  assert.equal(waiting.size,1,"capture must still wait before the image mounts");
  const image=delay();
  decoded();
  resume(image);
  assert.equal(waiting.size,0);
  const following=holdFrame(748,delay,resume);
  decoded(); // cleanup of 747 cannot release 748
  assert.equal(waiting.size,1);
  following(); // cancelled render
  assert.equal(waiting.size,0);
});

// Opt in inside the Cutroom image. Three tiny frames, one tab, no network.
// Inject a delayed image commit in a disposable template only. On the old
// path the middle frame shows the title on black. Repeating an adjacent
// frame cannot satisfy this check: only the middle frame has a green patch.
test("a delayed base image appears under the title on its own frame",{
  skip:process.env.CUTROOM_TEST_RENDER!=="1",timeout:120_000,
},async t=>{
  const root=fileURLToPath(new URL("../",import.meta.url));
  const work=await mkdtemp(path.join(tmpdir(),"base-video-"));
  t.after(()=>rm(work,{recursive:true,force:true}));
  for(const name of ["src","gfx","package.json",".browser-path"])
    await cp(path.join(root,name),path.join(work,name),{recursive:true});
  await symlink(path.join(root,"node_modules"),path.join(work,"node_modules"),"dir");
  const dir=path.join(work,"sample");
  await mkdir(path.join(dir,"out"),{recursive:true});
  const baseVideo=path.join(dir,"out","cut.mp4"), outPath=path.join(dir,"result.mp4");
  const ffmpeg=(...args)=>execFileSync("ffmpeg",["-v","error","-threads","1",...args]);
  ffmpeg("-f","lavfi","-i","color=c=0x185885:s=240x426:r=30:d=1,drawbox=x=80:y=190:w=80:h=80:c=0x7ce0bb:t=fill:enable='eq(n,7)'",
    "-c:v","libx264","-threads","1","-preset","ultrafast",baseVideo);
  await writeFile(path.join(dir,"timeline.json"),JSON.stringify({duration:1,frameRate:{numerator:30,denominator:1},
    segments:[{sourceStart:0,sourceEnd:1,programStart:0,programEnd:1}],words:[]}));
  await writeFile(path.join(dir,"graphics.json"),JSON.stringify({format:"cutroom-graphics-v1",captions:null,audio:[],
    overlays:[{id:"heading",type:"title",start:0,end:1,props:{text:"Title"}}]}));
  const file=path.join(work,"gfx/src/components/BaseVideo.tsx");
  assert.match(await readFile(path.join(work,"gfx/src/Main.tsx"),"utf8"),/<BaseVideo\s+src=\{p\.videoUrl\}/);
  const source=await readFile(file,"utf8");
  assert.match(source,/, OffthreadVideo,/);
  await writeFile(file,source.replace(", OffthreadVideo,",", OffthreadVideo as Source,")+ `
    import { useState } from "react"
    function OffthreadVideo(props:ComponentProps<typeof Source>) {
      const frame=useCurrentFrame()
      const [ready,setReady]=useState(false)
      useLayoutEffect(()=>{
        if (frame!==7) return
        const timer=setTimeout(()=>setReady(true),400)
        return ()=>clearTimeout(timer)
      },[frame])
      return frame===7 && !ready ? null : <Source {...props} />
    }
  `);
  for (const [key,value] of Object.entries({CUTROOM_RENDER_CONCURRENCY:"1",CUTROOM_DATA:path.join(work,"data")})) {
    const previous=process.env[key];
    t.after(()=>{if(previous===undefined) delete process.env[key]; else process.env[key]=previous;});
    process.env[key]=value;
  }
  const {renderGraphicsVideo}=await import(pathToFileURL(path.join(work,"src/graphics.js")));
  await renderGraphicsVideo(dir,{baseVideo,outPath,size:{width:240,height:426},duration:1,frameRange:[6,8]});
  const rgb=ffmpeg("-i",outPath,"-vf","crop=32:32:100:210,scale=1:1","-f","rawvideo","-pix_fmt","rgb24","-");
  assert.equal(rgb.length,9);
  assert.ok(rgb[2]>85 && rgb[8]>85 && rgb[1]<140 && rgb[7]<140);
  assert.ok(rgb[4]>175 && rgb[3]>65,"missing or stale camera frame: "+rgb.toString("hex"));
});
