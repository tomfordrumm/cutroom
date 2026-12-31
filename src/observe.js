// Both the archive CLI and opt-in worker use the same read-only observation.
import { execFile } from "node:child_process";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs, promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { runDecision } from "./agent.js";
import { codes, observationRows, observationBatches, parseObservation } from "./semantic-review.js";

const exec = promisify(execFile);
const json = async file => JSON.parse(await readFile(file, "utf8"));

async function videoInfo(video, timeline) {
  const {stdout} = await exec("ffprobe", ["-v","error","-select_streams","v:0","-show_entries",
    "stream=width,height,duration,avg_frame_rate,nb_frames","-of","json",video], {timeout:15000});
  const v = JSON.parse(stdout).streams[0];
  const [a,b] = v.avg_frame_rate.split("/").map(Number);
  const fps = a/b;
  if (!(fps > 0 && Math.abs(fps - timeline.frameRate.numerator / timeline.frameRate.denominator) < 0.01 &&
    Math.abs(Number(v.duration) - timeline.duration) <= 2/fps && Number.isSafeInteger(+v.nb_frames)))
    throw Error("Частота кадров или длина файла не соответствует склейке");
  return {fps, count:+v.nb_frames, portrait:v.height>=v.width};
}

async function sheet(video, info, rows, output, signal) {
  const frames = rows.flatMap(r => r.frames);
  if (frames.length !== rows.length*3 || frames.some((n,i) => !Number.isSafeInteger(n) ||
      n < 0 || n >= info.count || (i && n<=frames[i-1]) ||
      n < Math.round(rows[Math.floor(i/3)].start*info.fps) || n >= Math.round(rows[Math.floor(i/3)].end*info.fps)))
    throw Error("Неверная выборка кадров");
  const size = info.portrait ? "324:576" : "576:324";
  const filter = ["select='"+frames.map(n=>"eq(n,"+n+")").join("+")+"'",
    "scale="+size+":force_original_aspect_ratio=decrease","pad="+size+":(ow-iw)/2:(oh-ih)/2",
    "setsar=1","tile=3x"+rows.length+":padding=6:color=0x505050"].join(",");
  await exec("ffmpeg", ["-nostdin","-loglevel","error","-threads","2","-i",video,
    "-an","-vf",filter,"-frames:v","1","-q:v","2",output], {timeout:90000,signal});
  return readFile(output);
}

// Explicit local-only selection. Do not follow redirects or fall back to a hosted model.
async function localDecision(_, {prompt,image,model,logPath,from,count}) {
  const keys = Array.from({length:count},(_,i)=>"s"+(from+i+1));
  const issue = {type:"object",properties:{verdict:{enum:["revise","suggest","unsure"]},
    code:{enum:[...codes]},reason:{type:"string"},change:{type:"string"}},
    required:["verdict","code","reason","change"],additionalProperties:false};
  const format = {type:"object",properties:Object.fromEntries(keys.map(k=>[k,{oneOf:[{const:"pass"},issue]}])),
    required:keys,additionalProperties:false};
  const res = await fetch("http://127.0.0.1:11434/api/chat", {
    method:"POST", redirect:"error", signal:AbortSignal.timeout(150000),
    headers:{"Content-Type":"application/json"},
    body:JSON.stringify({model,stream:false,think:false,format,
      options:{temperature:0,num_ctx:8192,num_predict:1800},
      messages:[{role:"user",content:prompt,...(image && {images:[image.toString("base64")]})}]})
  });
  if (!res.ok) throw Error("Ollama HTTP "+res.status);
  const data = await res.json();
  await writeFile(logPath,data.message.content);
  const response = JSON.parse(data.message.content);
  const decision = JSON.stringify(keys.map((k,i)=>{
    const r = response[k];
    return r==="pass" ? [from+i+1,r] : [from+i+1,r?.verdict,r?.code,r?.reason,r?.change];
  }));
  return {decision,exitCode:0,model:data.model,usage:{inputTokens:data.prompt_eval_count,outputTokens:data.eval_count}};
}

export async function observe(options) {
  const root = await realpath(options.dir);
  const parent = await realpath(path.dirname(path.resolve(options.output)));
  if (parent===root || parent.startsWith(root+path.sep)) throw Error("Выберите отдельный каталог вне версии");
  return reviewVersion(options);
}

// Runs after the preview has been made. No path from this result to a repair.
export async function observePreview({mode,dir,agent,model,signal,decide}) {
  if (mode!=="observe" || !["codex","claude"].includes(agent)) return undefined;
  const deadline = AbortSignal.timeout(180000);
  try {
    const report = await reviewVersion({dir,agent,model,decide,output:path.join(dir,"semantic"),
      signal:signal ? AbortSignal.any([signal,deadline]) : deadline, maxCalls:8});
    return {mode,status:report.status,scenes:report.rows.length,calls:report.calls.length,
      elapsedMs:report.elapsedMs,report:"semantic/semantic-review.json"};
  } catch (error) {
    signal?.throwIfAborted();
    return {mode,status:"unavailable",error:error.message.slice(0,200)};
  }
}

async function reviewVersion({dir, video, output, agent, model="", decide, signal, maxCalls=Infinity}) {
  if (!["codex","claude","ollama"].includes(agent)) throw Error("Укажите codex, claude или ollama");
  if (agent==="ollama" && !["qwen3.5:4b","qwen3.5:2b","gemma4:e2b"].includes(model))
    throw Error("Нужна установленная локальная модель с поддержкой изображений");
  decide ??= agent==="ollama" ? localDecision : runDecision;
  const root = await realpath(dir);
  const file = await realpath(video ?? path.join(root,"out","preview.mp4"));
  const timeline = await json(path.join(root,"out","cut.timeline.json")).catch(err=>{
    if (err.code !== "ENOENT") throw err;
    return json(path.join(root,"timeline.json"));
  });
  const rows = observationRows(await json(path.join(root,"scenes.json")),timeline,await json(path.join(root,"gfx-review.json")));
  const info = await videoInfo(file,timeline);
  const started = Date.now();
  await mkdir(output,{mode:0o700});
  const report = {mode:"observe", agent, model:model || "default", started:new Date(started).toISOString(),
    status:"partial", video:info, rows, calls:[]};
  const save = async () => {
    report.elapsedMs = Date.now()-started;
    await writeFile(path.join(output,"semantic-review.json"), JSON.stringify(report,null,2)+"\n");
  };
  for (const stage of ["plan","visual"]) {
    for (const {from,count,prompt} of observationBatches(rows,stage==="visual",agent==="ollama")) {
      signal?.throwIfAborted();
      if (report.calls.length>=maxCalls) {
        report.stopReason = "call-limit";
        for (const row of rows) for (const field of ["plan","visual"]) row[field] ??= {verdict:"unavailable"};
        await save();
        return report;
      }
      const key = stage+"-"+(from+1);
      const subset = rows.slice(from,from+count);
      const call = {stage,from,count, prompt, status:"unavailable"};
      const start = Date.now();
      report.calls.push(call);
      try {
        let image;
        if (stage==="visual") {
          call.sheet = key+".jpg";
          image = await sheet(file,info,subset,path.join(output,call.sheet),signal);
        }
        const result = await decide(agent,{model,prompt,image,from,count,signal,semantic:true,logPath:path.join(output,key+".log")});
        call.usage = result.usage;
        call.model = result.model;
        if (result.exitCode !== 0) throw Error("CLI exit "+result.exitCode);
        const decisions = parseObservation(result.decision,from,count);
        subset.forEach((s,i)=>{ s[stage]=decisions[i]; });
        call.status = "reviewed";
      } catch (error) {
        call.error = String(error.message).slice(0,200);
        subset.forEach(s=>{ s[stage]={verdict:"unavailable"}; });
      }
      call.elapsedMs = Date.now()-start;
      await save();
      signal?.throwIfAborted();
    }
  }
  if (report.calls.every(c=>c.status==="reviewed")) report.status = "reviewed";
  await save();
  return report;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const options = Object.fromEntries(["dir","video","output","agent","model"].map(k=>[k,{type:"string"}]));
  const {values} = parseArgs({options});
  if (!values.dir || !values.output) throw Error("node src/observe.js --dir VERSION --output NEW_DIRECTORY --agent codex|claude|ollama [--video MP4] [--model MODEL]");
  const report = await observe(values);
  console.log(report.status, report.rows.length, "сцен,", report.calls.length, "запросов,", values.output);
  if (report.status !== "reviewed") process.exitCode = 2;
}
