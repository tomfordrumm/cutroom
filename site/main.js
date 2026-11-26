(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const fine = matchMedia("(hover: hover) and (pointer: fine)").matches;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  /* ---------- Scroll: timeline progress, timecode, nav ---------- */
  const scrub = $(".scrub");
  const tc = $("#tc");
  const nav = $(".nav");
  let lastY = scrollY;
  const pad = (n) => String(n).padStart(2, "0");
  function onScroll() {
    const max = document.documentElement.scrollHeight - innerHeight;
    const p = max > 0 ? clamp(scrollY / max, 0, 1) : 0;
    scrub.style.setProperty("--p", p.toFixed(4));
    // the whole page plays as a 3-minute reel at 25 fps
    const frames = Math.round(p * 180 * 25);
    const s = Math.floor(frames / 25);
    tc.textContent = `00:${pad(Math.floor(s / 60))}:${pad(s % 60)}:${pad(frames % 25)}`;
    const y = scrollY;
    nav.classList.toggle("is-hidden", y > 400 && y > lastY + 4);
    if (y < lastY - 4 || y < 400) nav.classList.remove("is-hidden");
    lastY = y;
    manifestUpdate();
    finalUpdate();
    tiltUpdate();
  }
  addEventListener("scroll", () => requestAnimationFrame(onScroll), { passive: true });

  /* ---------- Reveal on view ---------- */
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (e.isIntersecting) {
          e.target.classList.add("in");
          io.unobserve(e.target);
        }
      }
    },
    { threshold: 0.18, rootMargin: "0px 0px -6% 0px" }
  );
  $$(".reveal, .card").forEach((el) => io.observe(el));
  // stagger bento + numbers
  $$(".bento .card").forEach((c, i) => c.style.setProperty("--rd", `${(i % 3) * 0.08}s`));
  $$(".numbers .num").forEach((c, i) => c.style.setProperty("--rd", `${i * 0.1}s`));

  /* ---------- App window: player, timeline and captions in sync ---------- */
  const appwin = $(".appwin");
  const capEl = $("#captions");
  const uiTime = $("#uiTime");
  const uiSpoken = $("#uiSpoken");
  const uiTrack = $("#uiTrack");
  const uiPh = $("#uiPh");
  const DURATION = 58;
  const fmtT = (t, tenths) => {
    const m = Math.floor(t / 60);
    const sec = t - m * 60;
    return tenths ? `${m}:${sec.toFixed(1).padStart(4, "0")}` : `${m}:${pad(Math.floor(sec))}`;
  };
  const pct = (t) => `${(t / DURATION) * 100}%`;

  // kept segments of the version, drawn as the real timeline draws them
  const cuts = [0, 3.4, 7.9, 11.2, 16.8, 19.5, 24.1, 29.6, 33.0, 38.7, 42.2, 47.9, 51.3, 55.0, DURATION];
  let segHtml = "";
  for (let i = 0; i < cuts.length - 1; i++) segHtml += `<div class="ui-seg" style="left:${pct(cuts[i])};width:${pct(cuts[i + 1] - cuts[i])}"></div>`;
  // waveform: mirrored bars, quieter around the cuts
  let path = "";
  const N = 260;
  for (let i = 0; i < N; i++) {
    const t = (i / N) * DURATION;
    const near = Math.min(...cuts.map((c) => Math.abs(c - t)));
    const env = clamp(near / 0.6, 0.15, 1);
    const h = (6 + Math.abs(Math.sin(i * 0.37) * Math.cos(i * 0.11)) * 30 + Math.random() * 6) * env;
    const x = (i / N) * 1000;
    path += `M${x.toFixed(1)} ${(40 - h).toFixed(1)}h2.2v${(h * 2).toFixed(1)}h-2.2z`;
  }
  const waveSvg = `<svg class="ui-wave" viewBox="0 0 1000 80" preserveAspectRatio="none"><path d="${path}"/></svg>`;
  uiTrack.insertAdjacentHTML("afterbegin", `${segHtml}${waveSvg}<span class="ui-marker ui-marker--pending" style="left:${pct(31)}"><svg><use href="#i-msg"/></svg></span>`);
  // the comment step shows the same version's timeline
  $("#uiMiniTrack").insertAdjacentHTML("afterbegin", segHtml + waveSvg);
  $("#uiTicks").innerHTML = [0, 10, 20, 30, 40, 50].map((t) => `<span style="left:${pct(t)}">${fmtT(t)}</span>`).join("");

  // graphics track: the same overlays the reel shows
  const script = [
    ["Записал", "ролик", "за пять минут"],
    ["а смонтировал", "его", "агент"],
    ["вырезал", "все паузы", "и дубли"],
    ["поставил", "графику", "и музыку"],
    ["а я", "только", "правил"],
  ];
  const overlayEls = { a: $(".sticker--a"), b: $(".sticker--b"), stat: $(".stat-card"), lower: $(".lower") };
  const scenes = [["a"], ["lower"], ["stat"], ["b"], []];
  const OV = { a: ["sticker", "#8b5cf6"], lower: ["Подпись", "#14b8a6"], stat: ["Цифра", "#10b981"], b: ["sticker", "#8b5cf6"] };
  const pageLen = DURATION / script.length;
  $("#uiOverlays").innerHTML = scenes
    .map((keys, i) => keys.map((k) => `<span style="left:${pct(i * pageLen + 0.4)};width:${pct(pageLen - 1.6)};background:${OV[k][1]}">${OV[k][0]}</span>`).join(""))
    .join("");

  const flatWords = script.flatMap((page, i) => page.map((w, j) => ({ w, page: i, j })));
  const PAGE_MS = 2400;
  const LOOP_MS = PAGE_MS * script.length;
  let lastPage = -1;
  let lastWord = -1;
  function renderReel(ms) {
    const k = (ms % LOOP_MS) / LOOP_MS;
    const page = Math.floor(k * script.length);
    const inPage = (k * script.length) % 1;
    const word = Math.min(script[page].length - 1, Math.floor(inPage * 4)); // three words, then a beat
    const t = k * DURATION;
    uiPh.style.left = `${k * 100}%`;
    uiTime.textContent = `${fmtT(t, true)} / ${fmtT(DURATION)}`;
    if (page !== lastPage) {
      Object.values(overlayEls).forEach((o) => o.classList.remove("on"));
      scenes[page].forEach((key) => overlayEls[key].classList.add("on"));
      capEl.innerHTML = script[page].map((w) => `<span class="w">${w}</span>`).join(" ");
      lastPage = page;
      lastWord = -1;
    }
    if (word !== lastWord) {
      $$(".w", capEl).forEach((el, i) => {
        el.classList.toggle("shown", i <= word);
        el.classList.toggle("now", i === word);
      });
      // the real player shows the spoken line around the playhead
      const idx = flatWords.findIndex((f) => f.page === page && f.j === word);
      uiSpoken.innerHTML = flatWords
        .slice(Math.max(0, idx - 4), idx + 5)
        .map((f) => (f === flatWords[idx] ? `<span class="on">${f.w}</span>` : f.w))
        .join(" ");
      lastWord = word;
    }
  }
  if (reduce) renderReel(PAGE_MS * 0.6);
  else {
    let visible = true;
    new IntersectionObserver(([e]) => (visible = e.isIntersecting)).observe(appwin);
    const t0 = performance.now();
    const tick = (now) => {
      if (visible) renderReel(now - t0);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  /* ---------- Proposal cards: «Да» gets pressed, then the card settles ---------- */
  function loopProposal(card, startDelay) {
    const yes = $("[data-yes]", card);
    if (reduce) { card.classList.add("is-done"); return; }
    let begun = false;
    new IntersectionObserver(async ([e], obs) => {
      if (!e.isIntersecting || begun) return;
      begun = true;
      obs.disconnect();
      await wait(startDelay);
      for (;;) {
        yes.classList.add("is-pressed");
        await wait(220);
        yes.classList.remove("is-pressed");
        card.classList.add("is-done");
        await wait(4200);
        card.classList.remove("is-done");
        await wait(2600);
      }
    }, { threshold: 0.5 }).observe(card);
  }
  $$("[data-proposal]").forEach((c, i) => loopProposal(c, i === 0 ? 3200 : 1600));

  // the app window lies back a little and straightens as you scroll to it
  function tiltUpdate() {
    if (reduce || innerWidth < 900) return;
    const k = clamp(scrollY / (innerHeight * 0.5), 0, 1);
    appwin.style.setProperty("--tilt", `${(6 * (1 - k)).toFixed(2)}deg`);
  }

  /* ---------- Manifest: words light up as you read ---------- */
  const manifest = $(".manifest__text");
  (function splitWords(node) {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === 3) {
        const frag = document.createDocumentFragment();
        child.textContent.split(/(\s+)/).forEach((part) => {
          if (!part) return;
          if (/^\s+$/.test(part)) frag.append(" ");
          else {
            const s = document.createElement("span");
            s.className = "word";
            s.textContent = part;
            frag.append(s);
          }
        });
        child.replaceWith(frag);
      } else if (child.nodeType === 1) splitWords(child);
    }
  })(manifest);
  const words = $$(".word", manifest);
  function manifestUpdate() {
    const r = manifest.getBoundingClientRect();
    const p = clamp((innerHeight * 0.85 - r.top) / (r.height + innerHeight * 0.35), 0, 1);
    const n = reduce ? words.length : Math.round(p * words.length);
    words.forEach((w, i) => w.classList.toggle("lit", i < n));
  }

  /* ---------- How: active step, counter, terminal ---------- */
  const steps = $$(".step");
  const stepNum = $("#stepNum");
  const stepBar = $("#stepBar");
  let current = -1;
  // step 1 · «Новый ролик»: upload progress
  const busy = $("#uiBusy");
  const busyBar = $("#uiBusyBar");
  async function runDialog() {
    if (reduce) { busy.textContent = "Загружаю запись · 64%"; busyBar.style.width = "64%"; return; }
    for (;;) {
      for (let p = 0; p <= 100; p += 2) {
        busy.textContent = `Загружаю запись · ${p}%`;
        busyBar.style.width = `${p}%`;
        await wait(45);
      }
      busy.textContent = "Отправляю в монтаж…";
      busyBar.style.width = "0%";
      await wait(2200);
    }
  }

  // step 2 · the board card walks through the worker's real step lines
  const vcard = $("#uiVcard");
  const jobStep = $("#uiJobStep");
  const jobBar = $("#uiJobBar");
  const [colEdit, colReview] = $$(".ui-col");
  const jobSteps = [
    ["В очереди", null],
    ["Проверяю модели Whisper", null],
    ["Читаю звук и ищу паузы", 38],
    ["Ищу лицо в кадре", 72],
    ["Claude Code изучает материал", null],
    ["Claude Code: Bash: cutroom cut", null],
    ["Claude Code: Bash: cutroom gfx review", null],
    ["Проверяю раскладку графики", null],
    ["Рендер графики · 64%", 64],
    ["Выравниваю громкость", null],
  ];
  function placeCard(done) {
    const target = done ? colReview : colEdit;
    const other = done ? colEdit : colReview;
    vcard.classList.toggle("is-done", done);
    $(".ui-col__list", target).replaceChildren(vcard);
    $(".ui-col__list", other).innerHTML = '<p class="ui-empty">Пусто</p>';
    $("h5 span", target).textContent = "1";
    $("h5 span", other).textContent = "0";
    vcard.style.animation = "none";
    void vcard.offsetWidth;
    vcard.style.animation = "";
  }
  async function runBoard() {
    if (reduce) { jobStep.textContent = jobSteps[5][0]; return; }
    for (;;) {
      placeCard(false);
      for (const [label, p] of jobSteps) {
        jobStep.textContent = label;
        jobBar.parentElement.style.visibility = p == null ? "hidden" : "visible";
        jobBar.style.width = `${p ?? 0}%`;
        await wait(1100);
      }
      placeCard(true);
      await wait(3600);
    }
  }

  // step 3 · a comment at 0:15.2
  const comment = $("#uiComment");
  const typed = $("#uiTyped");
  const addBtn = $("#uiAdd");
  async function runComment() {
    const text = "убери кашель";
    if (reduce) { typed.textContent = text; comment.classList.add("is-added"); return; }
    for (;;) {
      comment.classList.remove("is-added");
      typed.textContent = "";
      await wait(900);
      for (const ch of text) {
        typed.textContent += ch;
        await wait(70 + Math.random() * 60);
      }
      await wait(600);
      addBtn.classList.add("is-pressed");
      await wait(200);
      addBtn.classList.remove("is-pressed");
      comment.classList.add("is-added");
      await wait(3400);
    }
  }
  const stepRunners = [runDialog, runBoard, runComment];
  const startedSteps = new Set();
  function startStep(i) {
    if (startedSteps.has(i) || !stepRunners[i]) return;
    startedSteps.add(i);
    stepRunners[i]();
  }

  const stepIO = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const i = steps.indexOf(e.target);
        e.target.classList.add("active");
        startStep(i);
        if (i !== current) {
          current = i;
          stepNum.classList.add("swap");
          setTimeout(() => {
            stepNum.textContent = pad(i + 1);
            stepNum.classList.remove("swap");
          }, 220);
          stepBar.style.width = `${((i + 1) / steps.length) * 100}%`;
        }
      }
    },
    { rootMargin: "-40% 0px -40% 0px" }
  );
  steps.forEach((s) => stepIO.observe(s));
  // on small screens, steps reveal as soon as visible
  const stepIOsmall = new IntersectionObserver(
    (entries) => entries.forEach((e) => {
      if (e.isIntersecting) {
        e.target.classList.add("active");
        startStep(steps.indexOf(e.target));
      }
    }),
    { threshold: 0.35 }
  );
  steps.forEach((s) => stepIOsmall.observe(s));

  /* ---------- Bento: pointer spotlight ---------- */
  if (fine) {
    $$(".card").forEach((c) =>
      c.addEventListener("pointermove", (e) => {
        const r = c.getBoundingClientRect();
        c.style.setProperty("--mx", `${e.clientX - r.left}px`);
        c.style.setProperty("--my", `${e.clientY - r.top}px`);
      })
    );
  }

  /* ---------- Wave card ---------- */
  const wave = $("#wave");
  const badRanges = [[9, 14], [27, 30], [44, 50], [62, 64]];
  let wh = "";
  for (let i = 0; i < 72; i++) {
    const bad = badRanges.some(([a, b]) => i >= a && i < b);
    const h = bad ? 10 + Math.random() * 18 : 20 + Math.abs(Math.sin(i * 0.55)) * 70 + Math.random() * 10;
    wh += `<i class="${bad ? "bad" : ""}" style="--h:${h.toFixed(0)}%"></i>`;
  }
  wave.innerHTML = wh;
  if (!reduce) {
    (async () => {
      for (;;) {
        await wait(2200);
        wave.classList.add("cutting");
        await wait(2400);
        wave.classList.remove("cutting");
      }
    })();
  } else wave.classList.add("cutting");

  /* ---------- Looks switcher (auto-cycles until touched) ---------- */
  const lp = $(".look-preview");
  const lookBtns = $$(".looks button");
  const lookNames = lookBtns.map((b) => b.dataset.look);
  let lookTimer;
  function setLook(name) {
    lp.dataset.look = name;
    lookBtns.forEach((b) => b.classList.toggle("is-on", b.dataset.look === name));
  }
  lookBtns.forEach((b) =>
    b.addEventListener("click", () => {
      clearInterval(lookTimer);
      setLook(b.dataset.look);
    })
  );
  if (!reduce) {
    let li = 0;
    lookTimer = setInterval(() => setLook(lookNames[(li = (li + 1) % lookNames.length)]), 2600);
  }

  /* ---------- Face card: safe zones per platform ---------- */
  const zone = $(".vf__zone");
  const zones = {
    shorts: { zt: "6%", zr: "16%", zb: "16%", zl: "4%" },
    reels: { zt: "8%", zr: "14%", zb: "22%", zl: "4%" },
    tiktok: { zt: "9%", zr: "18%", zb: "20%", zl: "4%" },
  };
  const zoneBtns = $$(".vf__tabs button");
  function setZone(k) {
    Object.entries(zones[k]).forEach(([n, v]) => zone.style.setProperty(`--${n}`, v));
    zoneBtns.forEach((b) => b.classList.toggle("is-on", b.dataset.zone === k));
  }
  let zoneTimer;
  zoneBtns.forEach((b) =>
    b.addEventListener("click", () => {
      clearInterval(zoneTimer);
      setZone(b.dataset.zone);
    })
  );
  setZone("shorts");
  if (!reduce) {
    const keys = Object.keys(zones);
    let zi = 0;
    zoneTimer = setInterval(() => setZone(keys[(zi = (zi + 1) % keys.length)]), 3000);
  }

  /* ---------- Versions card: tabs switch between versions ---------- */
  const vtabs = $$("#uiVtabs span");
  const vrows = $$(".ui-vlist div");
  if (!reduce && vtabs.length) {
    let vi = 2;
    setInterval(() => {
      vi = (vi + 1) % vtabs.length;
      vtabs.forEach((t, i) => t.classList.toggle("is-on", i === vi));
      vrows.forEach((r, i) => r.classList.toggle("is-on", i === vi));
    }, 2200);
  }

  /* ---------- Counters ---------- */
  const countIO = new IntersectionObserver(
    (entries) =>
      entries.forEach((e) => {
        if (!e.isIntersecting) return;
        countIO.unobserve(e.target);
        const el = e.target;
        const to = Number(el.dataset.count);
        const sign = to < 0 ? "−" : "";
        const abs = Math.abs(to);
        if (reduce) { el.textContent = sign + abs; return; }
        const t0 = performance.now();
        const ms = 1400;
        const step = (now) => {
          const k = clamp((now - t0) / ms, 0, 1);
          const v = Math.round(abs * (1 - Math.pow(1 - k, 4)));
          el.textContent = sign + v;
          if (k < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    { threshold: 0.6 }
  );
  $$("[data-count]").forEach((el) => countIO.observe(el));

  /* ---------- Copy install command ---------- */
  $$(".copy").forEach((b) =>
    b.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(b.dataset.copy);
        b.textContent = "Скопировано";
        b.classList.add("done");
      } catch {
        b.textContent = "Выделите вручную";
      }
      setTimeout(() => { b.textContent = "Скопировать"; b.classList.remove("done"); }, 2000);
    })
  );

  /* ---------- Magnetic buttons ---------- */
  if (fine && !reduce) {
    $$(".magnetic").forEach((b) => {
      b.addEventListener("pointermove", (e) => {
        const r = b.getBoundingClientRect();
        const x = e.clientX - r.left - r.width / 2;
        const y = e.clientY - r.top - r.height / 2;
        b.style.transform = `translate(${x * 0.18}px, ${y * 0.3}px)`;
      });
      b.addEventListener("pointerleave", () => (b.style.transform = ""));
    });
  }

  /* ---------- Final: scissors cut the line as you scroll ---------- */
  const cutline = $(".final__cutline");
  function finalUpdate() {
    const r = cutline.getBoundingClientRect();
    const p = reduce ? 1 : clamp((innerHeight - r.top) / (innerHeight * 0.75), 0, 1);
    cutline.style.setProperty("--p", `${(p * 100).toFixed(2)}%`);
  }

  onScroll();
})();
