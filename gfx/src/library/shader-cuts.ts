// Pixel transitions for the author's joins: WebGL2 fragment shaders over the two
// video frames. burn, dust, tiles, shatter and datamosh are ported from remocn
// (MIT, see LICENSE-remocn.md); ripple, swirl and morph are ours. Every shader
// gets u_from and u_to (the frames), u_progress 0–1, u_aspect (width / height)
// and u_center (the point it centres on, uv: x right, y down).

export type ShaderOptions = {
  direction: "left" | "right" | "up" | "down"
  seed: number
  /** rgb 0–1 */
  accent: [number, number, number]
  width: number
  height: number
}

type Uniform = (name: string) => WebGLUniformLocation | null
export type ShaderCut = { fragment: string; set?: (gl: WebGL2RenderingContext, uniform: Uniform, o: ShaderOptions) => void }

const HEAD = `#version 300 es
precision highp float;
uniform sampler2D u_from;
uniform sampler2D u_to;
uniform float u_progress;
uniform float u_aspect;
uniform vec2 u_center;
uniform float u_seed;
in vec2 v_uv;
out vec4 outColor;
const float PI = 3.141592653589793;
float hash(vec2 p) { return fract(sin(dot(p + u_seed * 0.137, vec2(127.1, 311.7))) * 43758.5453123); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 5; i++) { sum += noise(p) * amp; p *= 2.03; amp *= 0.5; }
  return sum * 1.032;
}
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
`

/** Burns through the leaving shot along a noise front, with charred edges, molten rim and embers. remocn ember-burn. */
const burn: ShaderCut = {
  fragment: `${HEAD}
uniform vec3 u_glow;
const float PATCHES = 5.0;
const float SOFT = 0.07;
const float CONTENT = 0.6;
const float HEAT = 0.5;
const float EMBERS = 0.5;
const float EMBER_GRID = 110.0;
void main() {
  vec2 skewed = vec2(v_uv.x * u_aspect, v_uv.y);
  float alive = smoothstep(0.0, 0.06, u_progress) * smoothstep(1.0, 0.94, u_progress);
  float brightness = luma(texture(u_from, v_uv).rgb);
  float field = clamp(clamp(fbm(skewed * PATCHES), 0.0, 1.0) * (1.0 - CONTENT * brightness * 0.9), 0.0, 1.0);
  float soft = SOFT;
  float margin = soft * 3.0 + 0.02;
  float front = mix(-margin, 1.0 + margin, pow(u_progress, 1.2));
  float depth = field - front;
  float intact = smoothstep(-soft, soft, depth);
  float arrived = 1.0 - intact;
  vec2 shimmer = vec2(
    noise(skewed * PATCHES * 2.4 + vec2(0.0, u_progress * 3.1)) - 0.5,
    noise(skewed * PATCHES * 2.4 + vec2(5.2, 1.7 + u_progress * 4.3)) - 0.5);
  float heatBand = depth / (soft * 6.0);
  float boil = exp(-heatBand * heatBand) * alive * HEAT * 0.14;
  vec4 from = texture(u_from, v_uv + shimmer * boil * intact);
  vec4 to = texture(u_to, v_uv - shimmer * boil * arrived);
  float ramp = depth / (soft * 2.2);
  float charBand = (ramp - 0.55) * 1.5;
  float moltenBand = (ramp + 0.55) * 1.5;
  float rimBand = depth / (soft * 1.1);
  float charred = intact * exp(-charBand * charBand) * alive;
  float molten = arrived * exp(-moltenBand * moltenBand) * alive;
  float rim = exp(-rimBand * rimBand) * alive;
  float since = clamp(-depth / (soft * 3.0), 0.0, 1.0);
  float emberBand = depth / (soft * 2.6);
  vec2 emberSpace = skewed + vec2(0.0, u_progress * 0.42);
  float cellSeed = hash(floor(emberSpace * EMBER_GRID));
  float ember = step(1.0 - EMBERS * 0.08, cellSeed) * arrived * exp(-emberBand * emberBand) * alive;
  vec3 sparkSource = texture(u_from, v_uv + vec2(0.0, since * 0.07)).rgb;
  vec4 color = mix(to, from, intact);
  color.rgb *= 1.0 - charred * 0.92;
  color.rgb += (color.rgb * 1.2 + u_glow * 0.6) * molten;
  vec3 spark = mix(u_glow, sparkSource * 1.4 + u_glow * 0.3, 0.5);
  color.rgb += u_glow * min(rim * 0.85, 1.4) + spark * ember * 1.3;
  outColor = vec4(color.rgb, 1.0);
}`,
  set: (gl, uniform) => gl.uniform3f(uniform("u_glow"), 1, 0.478, 0.184),
}

/** The leaving shot breaks into glittering dust that drifts off and settles as the new one. remocn particle-dissolve. */
const dust: ShaderCut = {
  fragment: `${HEAD}
uniform float u_cells;
const float SCATTER = 0.08;
const float SHIMMER = 0.6;
const float ABERRATION = 0.5;
const float STAGGER = 0.55;
vec4 grab(sampler2D tex, vec2 uv, vec2 dir, float amount) {
  vec4 centre = texture(tex, uv);
  return vec4(texture(tex, uv + dir * amount).r, centre.g, texture(tex, uv - dir * amount).b, centre.a);
}
void main() {
  vec2 grid = vec2(u_cells * u_aspect, u_cells);
  vec2 skewed = vec2(v_uv.x * u_aspect, v_uv.y);
  vec2 centred = skewed - vec2(u_center.x * u_aspect, u_center.y);
  float spatial = clamp(length(centred) / 0.62, 0.0, 1.0);
  float order = mix(fbm(skewed * 2.2), spatial, 0.55) * STAGGER;
  float span = max(1.0 - STAGGER, 0.08);
  float phase = clamp((u_progress - order) / span, 0.0, 1.0);
  float dust = sin(phase * PI);
  vec2 flow = vec2(
    fbm(skewed * 3.0 + vec2(0.0, u_progress * 0.8)),
    fbm(skewed * 3.0 + vec2(5.3, 2.7 - u_progress * 0.7))) - 0.5;
  vec2 aim = flow * 2.0 + normalize(centred + 0.0001) * 0.7;
  vec2 heading = aim / max(length(aim), 0.0001);
  float bright = luma(texture(u_from, v_uv).rgb);
  float travel = SCATTER * dust * (0.18 + bright * 1.25);
  vec2 drift = vec2(heading.x / u_aspect, heading.y) * travel;
  float split = ABERRATION * dust * 0.35;
  vec4 leaving = grab(u_from, v_uv - drift, drift, split);
  vec4 arriving = grab(u_to, v_uv + drift, -drift, split);
  vec4 base = mix(leaving, arriving, smoothstep(0.25, 0.75, phase));
  base.rgb = mix(base.rgb, vec3(luma(base.rgb)), dust);
  base.rgb *= 1.0 - dust * 0.25;
  vec2 g = (v_uv - drift) * grid;
  vec2 origin = floor(g);
  float cover = 0.0;
  float light = 0.0;
  for (int oy = -1; oy <= 1; oy++) {
    for (int ox = -1; ox <= 1; ox++) {
      vec2 cell = origin + vec2(float(ox), float(oy));
      vec2 jitter = vec2(hash(cell + 3.1), hash(cell + 8.7));
      float mote = hash(cell + 13.7);
      float twinkle = 0.5 + 0.5 * sin(u_progress * (12.0 + mote * 30.0) + mote * 6.2831);
      float radius = (0.36 + 0.46 * hash(cell + 21.3)) * (0.65 + 0.6 * twinkle);
      float hit = 1.0 - smoothstep(radius * 0.45, radius, length(g - (cell + jitter)));
      cover = max(cover, hit);
      light = max(light, hit * mote * twinkle);
    }
  }
  cover = mix(1.0, cover, dust);
  light *= dust;
  vec4 speck = vec4(base.rgb + vec3(0.36 * light * SHIMMER), 1.0);
  vec4 gap = vec4(base.rgb * (1.0 - dust * 0.6), 1.0);
  outColor = mix(gap, speck, cover);
}`,
  set: (gl, uniform, o) => gl.uniform1f(uniform("u_cells"), o.height / Math.max(4 * (o.height / 1080), 1)),
}

/** A wave of tiles lifts off the frame from the centre point and lands showing the new shot. remocn grid-wave. */
const tiles: ShaderCut = {
  fragment: `${HEAD}
uniform vec2 u_grid;
uniform vec3 u_tint;
const float WAVE = 0.16;
const float LIFT = 0.7;
const float GAP = 0.12;
float waveCoord(vec2 p) {
  vec2 off = (p - u_center) * vec2(u_aspect, 1.0);
  vec2 far = max(u_center, 1.0 - u_center) * vec2(u_aspect, 1.0);
  return length(off) / length(far);
}
void main() {
  float front = u_progress * (1.0 + 6.0 * WAVE) - 3.0 * WAVE;
  float selfPass = smoothstep(-WAVE * 0.4, WAVE * 0.4, front - waveCoord(v_uv));
  vec4 base = mix(texture(u_from, v_uv), texture(u_to, v_uv), selfPass);
  float edge = 0.5 - GAP * 0.5;
  vec2 anchor = floor(v_uv * u_grid);
  vec4 face = vec4(0.0);
  float depth = -1.0;
  for (int oy = -1; oy <= 1; oy++) {
    for (int ox = -1; ox <= 1; ox++) {
      vec2 cell = anchor + vec2(float(ox), float(oy));
      vec2 centre = (cell + 0.5) / u_grid;
      float stagger = (hash(cell) - 0.5) * WAVE * 0.4;
      float w = front - waveCoord(centre) + stagger;
      float band = w / WAVE;
      float pulse = exp(-band * band);
      if (pulse <= depth) continue;
      float rise = pulse * LIFT;
      vec2 lean = centre - u_center;
      lean = lean / max(length(lean), 0.0001) * rise * 0.15;
      float grow = 1.0 + rise * 0.5;
      vec2 q = (v_uv - centre) * u_grid;
      vec2 top = (q - lean) / grow;
      float onTop = max(abs(top.x), abs(top.y));
      float onFoot = max(abs(q.x), abs(q.y));
      bool lit = onTop <= edge;
      if (!lit && onFoot > edge) continue;
      depth = pulse;
      float pass = smoothstep(-WAVE * 0.4, WAVE * 0.4, w);
      vec2 local = lit ? top : clamp(top, -edge, edge);
      vec2 src = centre + local / u_grid;
      vec4 col = mix(texture(u_from, src), texture(u_to, src), pass);
      if (lit) {
        col.rgb = mix(col.rgb, u_tint, pulse * 0.2);
        col.rgb *= 1.0 + pulse * 0.1;
        // A rim of accent light on the lifted tile.
        col.rgb = mix(col.rgb, u_tint, smoothstep(edge - 0.07, edge, onTop) * pulse * 0.85);
      } else { col.rgb = mix(col.rgb, u_tint, pulse * 0.06); col.rgb *= 1.0 - pulse * 0.5; }
      face = col;
    }
  }
  outColor = vec4((face + base * (1.0 - face.a)).rgb, 1.0);
}`,
  set: (gl, uniform, o) => {
    const size = 90 * (Math.min(o.width, o.height) / 1080)
    gl.uniform2f(uniform("u_grid"), Math.max(Math.round(o.width / size), 2), Math.max(Math.round(o.height / size), 2))
    gl.uniform3f(uniform("u_tint"), ...o.accent)
  },
}

/** Small cells of the frame shear apart with colour fringes and grain, and close up on the new shot. remocn displacement. */
const shatter: ShaderCut = {
  fragment: `${HEAD}
uniform vec2 u_cells;
const float SHIFT = 1.0;
const float ABERRATION = 1.0;
const float GRAIN = 0.5;
const float STAGGER = 0.45;
void main() {
  vec2 cell = floor(v_uv * u_cells);
  float h1 = hash(cell);
  float h2 = hash(cell + 7.3);
  float h3 = hash(cell + 13.1);
  float phase = clamp((u_progress - h3 * STAGGER) / max(1.0 - STAGGER, 0.1), 0.0, 1.0);
  float shear = sin(phase * PI);
  vec2 aim = vec2((h1 - 0.5) * 2.0, (h2 - 0.5) * 0.7);
  vec2 dir = aim / max(length(aim), 0.0001);
  vec2 off = dir * shear * SHIFT * 1.4 / u_cells;
  vec2 fringe = off * ABERRATION * 0.35;
  float swap = smoothstep(0.34, 0.66, phase);
  vec4 mid = mix(texture(u_from, v_uv - off), texture(u_to, v_uv - off), swap);
  float red = mix(texture(u_from, v_uv - off - fringe).r, texture(u_to, v_uv - off - fringe).r, swap);
  float blue = mix(texture(u_from, v_uv - off + fringe).b, texture(u_to, v_uv - off + fringe).b, swap);
  vec3 col = vec3(red, mid.g, blue);
  float speck = hash(floor(v_uv * vec2(u_aspect, 1.0) * 460.0) + floor(u_progress * 30.0) * 1.7) - 0.5;
  col += vec3(speck * GRAIN * shear * 0.5);
  col *= 1.0 - 0.12 * shear;
  outColor = vec4(col, 1.0);
}`,
  set: (gl, uniform, o) => gl.uniform2f(uniform("u_cells"), 40, Math.max((40 * o.height) / o.width, 2)),
}

/** Torn rows, corrupted blocks and an RGB split, like a broken stream, handing over row by row. remocn glitch-cut. */
const datamosh: ShaderCut = {
  fragment: `${HEAD}
const float INTENSITY = 1.0;
const float SLICES = 24.0;
const float RGB_SPLIT = 1.0;
const float BLOCK_NOISE = 0.6;
const float STEPS = 22.0;
const float BLOCK_COLUMNS = 16.0;
vec4 sampleSplit(sampler2D tex, vec2 uv, float split) {
  vec4 center = texture(tex, uv);
  return vec4(texture(tex, vec2(uv.x + split, uv.y)).r, center.g, texture(tex, vec2(uv.x - split, uv.y)).b, 1.0);
}
void main() {
  float energy = pow(max(sin(u_progress * PI), 0.0), 0.7);
  float clock = floor(u_progress * STEPS);
  float row = floor(v_uv.y * SLICES);
  float torn = step(0.45, hash(vec2(row, clock)));
  float amount = hash(vec2(row + 17.0, clock * 1.7 + 3.0)) - 0.5;
  float sliceShift = amount * 0.3 * INTENSITY * energy * torn;
  vec2 block = vec2(floor(v_uv.x * BLOCK_COLUMNS), row);
  float corrupt = step(1.0 - BLOCK_NOISE * 0.5 * energy, hash(block + clock * 7.3));
  float blockShift = (hash(block + clock * 3.1 + 5.0) - 0.5) * 0.2 * INTENSITY * corrupt;
  vec2 uv = vec2(fract(v_uv.x + sliceShift + blockShift), v_uv.y);
  float split = RGB_SPLIT * 0.018 * energy * (0.35 + abs(amount));
  float cut = 0.5 + (hash(vec2(row, 91.0)) - 0.5) * 0.32;
  float handed = step(cut, u_progress);
  vec4 from = sampleSplit(u_from, uv, split);
  vec4 to = sampleSplit(u_to, uv, split);
  vec4 color = mix(from, to, handed);
  vec4 leaked = mix(to, from, handed);
  float leak = corrupt * step(0.55, hash(block + clock * 11.0 + 13.0));
  color = mix(color, leaked, leak * 0.8);
  color.rgb += vec3(0.05, 0.015, 0.09) * energy * torn * hash(vec2(row, clock + 41.0));
  outColor = vec4(color.rgb, 1.0);
}`,
}

/** A ring of water runs out from the centre point; inside it is the new shot. */
const ripple: ShaderCut = {
  fragment: `${HEAD}
void main() {
  vec2 d = (v_uv - u_center) * vec2(u_aspect, 1.0);
  float r = length(d);
  vec2 far = max(u_center, 1.0 - u_center) * vec2(u_aspect, 1.0);
  float reach = length(far) + 0.12;
  float t = u_progress;
  float radius = mix(-0.08, reach, t);
  float dist = r - radius;
  float energy = sin(t * PI);
  float ring = exp(-dist * dist * 55.0);
  vec2 dir = d / max(r, 0.0001);
  // Ripples trail inside the front and die out toward the centre.
  float trail = smoothstep(0.0, -0.35, dist) * exp(dist * 4.0);
  float wave = sin(dist * 70.0 - t * 18.0);
  vec2 off = dir * (ring * 0.09 + trail * 0.025 * wave) * energy;
  vec2 uv = v_uv - vec2(off.x / u_aspect, off.y);
  vec2 fringe = vec2(off.x / u_aspect, off.y) * 0.35;
  float inside = smoothstep(0.03, -0.03, dist);
  vec4 col = mix(texture(u_from, uv), texture(u_to, uv), inside);
  col.r = mix(texture(u_from, uv - fringe).r, texture(u_to, uv - fringe).r, inside);
  col.b = mix(texture(u_from, uv + fringe).b, texture(u_to, uv + fringe).b, inside);
  // Light caught on the crest of the ring and the ripples behind it.
  col.rgb += vec3(ring * 0.16 + trail * 0.06 * max(wave, 0.0)) * energy;
  outColor = vec4(col.rgb, 1.0);
}`,
}

/** The frame winds into a whirlpool around the centre point and unwinds as the new shot. */
const swirl: ShaderCut = {
  fragment: `${HEAD}
uniform float u_turn;
void main() {
  float t = u_progress;
  float energy = sin(t * PI);
  vec2 d = (v_uv - u_center) * vec2(u_aspect, 1.0);
  float r = length(d);
  float radius = 0.9;
  float fall = smoothstep(radius, 0.0, r);
  float angle = u_turn * energy * fall * fall * 4.5;
  float s = sin(angle);
  float c = cos(angle);
  vec2 q = vec2(d.x * c - d.y * s, d.x * s + d.y * c) * (1.0 - 0.25 * energy * fall);
  vec2 uv = u_center + q / vec2(u_aspect, 1.0);
  uv = abs(mod(uv + 1.0, 2.0) - 1.0);
  vec4 col = mix(texture(u_from, uv), texture(u_to, uv), smoothstep(0.38, 0.62, t));
  outColor = vec4(col.rgb, 1.0);
}`,
  set: (gl, uniform, o) => gl.uniform1f(uniform("u_turn"), o.direction === "left" || o.direction === "up" ? -1 : 1),
}

/** Each shot bends along the other's light and shade as they melt into each other. */
const morph: ShaderCut = {
  fragment: `${HEAD}
void main() {
  float t = u_progress;
  float energy = sin(t * PI);
  vec4 a = texture(u_from, v_uv);
  vec4 b = texture(u_to, v_uv);
  vec2 pullA = (b.rg - 0.5) * 2.0 + (noise(v_uv * 6.0 + t * 2.0) - 0.5);
  vec2 pullB = (a.rg - 0.5) * 2.0 + (noise(v_uv * 6.0 - t * 2.0 + 9.0) - 0.5);
  vec2 uvA = v_uv + pullA * 0.09 * t * energy;
  vec2 uvB = v_uv - pullB * 0.09 * (1.0 - t) * energy;
  vec4 col = mix(texture(u_from, uvA), texture(u_to, uvB), smoothstep(0.2, 0.8, t));
  col.rgb *= 1.0 + 0.06 * energy;
  outColor = vec4(col.rgb, 1.0);
}`,
}

export const SHADER_CUTS = { burn, dust, tiles, shatter, datamosh, ripple, swirl, morph }
export type ShaderKind = keyof typeof SHADER_CUTS
export const isShaderKind = (kind: string): kind is ShaderKind => kind in SHADER_CUTS
