// A card index at night. Every section is a sheet in the drawer of its document, and the question is a strip of light:
// where it passes, each sheet rises as high as it is similar to the question. The best ones fly into the list.
import {
  BoxGeometry, CanvasTexture, CustomBlending, DoubleSide, Group, InstancedBufferAttribute, InstancedMesh, LinearMipmapLinearFilter,
  Matrix4, Mesh, OneFactor, OneMinusSrcAlphaFactor, PerspectiveCamera, PlaneGeometry, Quaternion, Raycaster, Scene,
  ShaderMaterial, Vector2, Vector3, WebGLRenderer,
} from "./vendor/three.min.js";

const EYE = 30; // distance of the camera
const VIEW = 2 * EYE * Math.tan((15 * Math.PI) / 180); // height of the picture at distance 0
const SHEET = [1, 1.3];
const WRITTEN = 0.62; // share of the sheet with real text, the rest is hidden in the drawer or only hinted at
const WALL = 0.56; // height of a drawer
const REST = -0.62; // how deep a sheet without any similarity stands
const RISE = 1.16; // how much higher the best one stands
const LEAN = -0.13;
const TURN = [0.6, -0.2]; // how the index lies before the eye
const ASIDE = 0.2; // room between drawers
const WIDEST = 480; // a flying sheet in CSS pixels, more would be blurred
const PRINT = 18 / 25; // size of a title in the list, compared with a sheet that is 256 pixels wide
const PULL = 0.3; // share of the time in which a sheet that somebody takes out is still in its drawer
const CELL = [256, Math.round(256 * SHEET[1] * WRITTEN)];

const clamp = (value) => Math.min(1, Math.max(0, value));
const mix = (from, to, share) => from + (to - from) * share;
const settle = (share) => 1 - (1 - share) ** 4;
const swing = (share) => (share < 0.5 ? 4 * share ** 3 : 1 - (2 - 2 * share) ** 3 / 2);
const spring = (share) => 1 - Math.exp(-6 * share) * Math.cos(7.5 * share) * (1 - share);

const SHEET_SHAPE = `
  attribute vec4 aCell;
  attribute vec4 aState; // light, yellow, end of the title, opacity
  attribute vec2 aFold; // how much is folded away from below, how much smaller the print is
  varying vec2 vUv, vFold;
  varying vec4 vCell, vState;
  varying vec3 vWorld;
  varying float vHigh;
  void main() {
    vUv = uv;
    vCell = aCell;
    vState = aState;
    vFold = aFold;
    vec4 at = instanceMatrix * vec4(position, 1.0);
    vHigh = at.y;
    vec4 world = modelMatrix * at;
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }`;

const SHEET_COLOR = `
  uniform sampler2D uMap;
  uniform vec3 uStrip, uAlong;
  uniform float uPower, uFloor;
  varying vec2 vUv, vFold;
  varying vec4 vCell, vState;
  varying vec3 vWorld;
  varying float vHigh;
  void main() {
    if (vHigh < uFloor) discard;
    vec2 paperAt = vec2(gl_FrontFacing ? vUv.x : 1.0 - vUv.x, 1.0 - vUv.y);
    vec2 end = vec2(1.0, 1.0 - vFold.x);
    if (paperAt.y > end.y) discard;
    vec2 at = paperAt * (1.0 + vFold.y);
    float text = 1.0;
    float yellow = 0.0;
    if (gl_FrontFacing && at.x < 1.0 && at.y < 1.0) {
      if (at.y < ${WRITTEN.toFixed(2)}) {
        text = texture2D(uMap, vCell.xy + vec2(at.x, at.y / ${WRITTEN.toFixed(2)}) * vCell.zw).r;
        yellow = vState.y * step(0.045, at.x) * step(at.x, 0.955) * step(0.035, at.y) * step(at.y, vState.z * ${WRITTEN.toFixed(2)});
      } else {
        float row = at.y * 26.0;
        float stop = 0.62 + 0.3 * fract(sin(floor(row) * 12.9 + vCell.x * 78.2 + vCell.y * 37.7) * 43758.5);
        text = 1.0 - 0.34 * step(0.35, fract(row)) * step(fract(row), 0.62) * step(0.08, at.x) * step(at.x, stop);
      }
    }
    vec3 paper = mix(vec3(0.05, 0.075, 0.12), vec3(1.0, 0.985, 0.95), text);
    paper *= mix(vec3(1.0), vec3(1.0, 0.83, 0.2), yellow);
    vec2 rim = min(paperAt, end - paperAt) * vec2(${SHEET[0].toFixed(2)}, ${SHEET[1].toFixed(2)});
    paper *= mix(0.6, 1.0, smoothstep(0.0, 0.014, min(rim.x, rim.y)));
    vec3 off = vWorld - uStrip;
    float apart = length(off - uAlong * dot(off, uAlong));
    float strip = uPower * 1.15 / (1.0 + 2.2 * apart * apart);
    float deep = uFloor < -50.0 ? 1.0 : mix(0.4, 1.0, smoothstep(${(WALL - 0.05).toFixed(2)}, ${(WALL + 0.7).toFixed(2)}, vHigh));
    vec3 light = vState.x * deep * vec3(0.95, 0.97, 1.0) + strip * vec3(1.0, 0.92, 0.76);
    gl_FragColor = vec4(min(paper * min(light, vec3(1.02, 0.985, 0.98)), vec3(1.0)), vState.w); // in full light, the color of the list
  }`;

const WOOD_SHAPE = `
  varying vec2 vUv;
  varying vec3 vWorld, vFacing;
  void main() {
    vUv = uv;
    vFacing = normalize(mat3(modelMatrix) * normal);
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }`;

const WOOD_COLOR = `
  uniform sampler2D uMap;
  uniform float uLabel, uPower;
  uniform vec3 uStrip, uAlong;
  varying vec2 vUv;
  varying vec3 vWorld, vFacing;
  void main() {
    vec3 color = vec3(0.135, 0.23, 0.36);
    float lit = 0.5 + 0.5 * max(0.0, dot(normalize(vFacing), normalize(vec3(-0.3, 0.55, 0.78))));
    vec3 off = vWorld - uStrip;
    float apart = length(off - uAlong * dot(off, uAlong));
    vec3 light = lit * vec3(0.95, 0.98, 1.0) + uPower * 0.9 / (1.0 + 1.6 * apart * apart) * vec3(1.0, 0.92, 0.76);
    if (uLabel > 0.5) {
      vec4 label = texture2D(uMap, vec2(vUv.x, 1.0 - vUv.y));
      color = mix(color, label.rgb / max(label.a, 0.001), label.a);
    }
    gl_FragColor = vec4(min(color * light, vec3(1.0)), 1.0);
  }`;

const GLOW_SHAPE = `
  varying vec2 vAt;
  void main() { vAt = position.xy * 2.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const FLOOR_COLOR = `
  uniform vec2 uSize, uIndex;
  uniform float uPower, uStripZ;
  varying vec2 vAt;
  void main() {
    vec2 at = vAt * uSize * 0.5;
    vec2 out_ = max(abs(at) - uIndex * 0.5, 0.0);
    float shadow = 0.7 * exp(-length(out_) * 1.5);
    vec2 bar = vec2(max(abs(at.x) - uIndex.x * 0.5, 0.0), at.y + uStripZ);
    float light = uPower * 0.26 / (1.0 + 1.4 * dot(bar, bar)) * smoothstep(1.0, 0.5, length(vAt));
    gl_FragColor = vec4(vec3(1.0, 0.86, 0.62) * light, max(shadow, light * 0.5) * smoothstep(1.0, 0.65, length(vAt)));
  }`;

const HALO_COLOR = `
  uniform float uPower;
  varying vec2 vAt;
  void main() {
    float along = smoothstep(1.0, 0.8, abs(vAt.x));
    float core = exp(-abs(vAt.y) * 46.0) * 1.5;
    float halo = exp(-abs(vAt.y) * 7.0) * 0.3;
    float light = (core + halo * smoothstep(1.0, 0.3, abs(vAt.x))) * along * uPower;
    gl_FragColor = vec4(vec3(1.0, 0.94, 0.8) * light, min(1.0, light * 0.6));
  }`;

const flat = new PlaneGeometry(1, 1);
const sheetForm = new PlaneGeometry(...SHEET).translate(0, SHEET[1] / 2, 0);
const box = new BoxGeometry(1, 1, 1);

const widths = new Map();

/** The width of a word. Most words come many times, and measuring is slow. */
function widthOf(context, word) {
  const key = `${context.font} ${word}`;
  if (!widths.has(key)) widths.set(key, context.measureText(word).width);
  return widths.get(key);
}

/** Lines of a text that fit into a width, at most `most` of them. */
function wrap(context, text, width, most) {
  const lines = [];
  const space = widthOf(context, " ");
  let line = "";
  let long = 0;
  for (const word of text.split(/\s+/)) {
    const own = widthOf(context, word);
    if (line && long + space + own > width) {
      lines.push(line);
      line = word;
      long = own;
      if (lines.length === most) return lines;
    } else {
      line = line ? `${line} ${word}` : word;
      long += own + (long ? space : 0);
    }
  }
  if (line) lines.push(line);
  return lines;
}

export class CardIndex {
  /** `context` is the WebGL context of the canvas, `place` the element that keeps room for the index, `still` shows everything without motion. */
  constructor(canvas, context, place, still) {
    this.canvas = canvas;
    this.place = place;
    this.still = still;
    this.renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: true });
    if (this.isSoftware()) this.still = true;
    this.scene = new Scene();
    this.camera = new PerspectiveCamera(30, 1, 6, 70);
    this.camera.position.z = EYE;
    this.group = new Group();
    this.scene.add(this.group);
    this.light = { uStrip: { value: new Vector3() }, uAlong: { value: new Vector3(1, 0, 0) }, uPower: { value: 0 } };
    this.lamp = { z: 0, power: 0 };
    this.sheets = [];
    this.flights = [];
    this.pointer = { x: 0, y: 0 };
    this.tilt = { x: 0, y: 0 };
    this.run = 0;
    this.tweens = new Set();
    this.detail = 1; // share of the full resolution
    this.pace = 0;
    this.visible = true;
    this.floor = this.glow(FLOOR_COLOR, { uSize: { value: new Vector2(14, 14) }, uIndex: { value: new Vector2(1, 1) }, uStripZ: { value: 0 } });
    this.floor.scale.set(14, 14, 1);
    this.floor.rotation.x = -Math.PI / 2;
    this.halo = this.glow(HALO_COLOR, {});
    this.halo.renderOrder = 3;
    this.drawers = new Group();
    this.group.add(this.floor, this.drawers, this.halo);
    this.resize();
    new ResizeObserver(() => this.resize()).observe(canvas);
    new ResizeObserver(() => { this.room = null; this.wake(); }).observe(place);
    document.addEventListener("visibilitychange", () => this.wake());
    new IntersectionObserver(([entry]) => {
      this.visible = entry.isIntersecting;
      this.wake();
    }).observe(canvas);
  }

  /** True if the processor draws in place of a graphics card. A scene in motion would freeze the page then. */
  isSoftware() {
    const gl = this.renderer.getContext();
    const about = gl.getExtension("WEBGL_debug_renderer_info");
    return /swiftshader|llvmpipe|basic render/i.test(gl.getParameter(about ? about.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  }

  /** True if this computer draws the scene fast enough for motion. */
  isFast() {
    const gl = this.renderer.getContext();
    const times = [0, 1, 2, 3].map(() => {
      const start = performance.now();
      this.renderer.render(this.scene, this.camera);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); // waits until the drawing is done
      return performance.now() - start;
    });
    return Math.min(...times.slice(1)) < 80; // the first one builds the shaders
  }

  glow(fragmentShader, uniforms) {
    return new Mesh(flat, new ShaderMaterial({
      uniforms: { ...uniforms, uPower: this.light.uPower },
      vertexShader: GLOW_SHAPE,
      fragmentShader,
      transparent: true,
      depthWrite: false,
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
    }));
  }

  // Building

  /** Put the sections of some documents into drawers. A section has a title and the beginning of its text. */
  fill(documents) {
    this.run++;
    this.tweens.clear();
    this.empty();
    const columns = Math.min(3, documents.length);
    const rows = Math.ceil(documents.length / columns);
    const deep = Math.min(3.1, 6.6 / rows - 0.34);
    this.size = [columns * (SHEET[0] + ASIDE) + 0.12, rows * (deep + 0.34)];
    this.room = null;
    this.sheets = documents.flatMap(({ sections }, index) => {
      const x = ((index % columns) - (columns - 1) / 2) * (SHEET[0] + ASIDE);
      const front = this.size[1] / 2 - 0.12 - Math.floor(index / columns) * (deep + 0.34);
      const step = Math.min(0.16, (deep - 0.2) / sections.length);
      const askew = Math.min(0.0175, step * 0.7); // more, and neighbours would cut through each other at the edges
      this.addDrawer(documents[index], x, front, deep);
      return sections.map((section, place) => ({
        ...section, x, z: front - 0.08 - (place + 0.5) * step, turn: Math.sin(place * 91.7 + index * 13.1) * askew,
        drawer: index, out: 0, gone: false, now: 0, from: 0, to: 0, light: 0.3, lightFrom: 0.3, lightTo: 0.3, yellow: 0, best: false,
      }));
    });
    this.drawAtlas();
    this.mesh = this.build(this.sheets, 0.02);
    this.copies = this.build(this.sheets.slice(0, 5), -99);
    this.copies.renderOrder = 4;
    this.copies.count = 0;
    this.group.add(this.mesh);
    this.scene.add(this.copies);
    this.floor.material.uniforms.uIndex.value.set(...this.size);
    this.halo.scale.set(this.size[0] * 1.32, 3.4, 1);
    this.sheets.forEach((sheet, index) => this.put(sheet, index));
    this.wake();
  }

  empty() {
    for (const mesh of [this.mesh, this.copies]) {
      if (!mesh) continue;
      mesh.removeFromParent();
      mesh.geometry.dispose();
      mesh.material.dispose();
      mesh.dispose();
    }
    for (const part of this.drawers.children) {
      part.material.uniforms.uMap.value?.dispose();
      part.material.dispose();
    }
    this.drawers.clear();
    this.atlas?.dispose();
    this.flights = [];
    this.held = null;
  }

  build(sheets, floor) {
    const form = sheetForm.clone();
    form.setAttribute("aCell", new InstancedBufferAttribute(new Float32Array(sheets.flatMap(({ cell }) => cell)), 4));
    form.setAttribute("aState", new InstancedBufferAttribute(new Float32Array(sheets.length * 4), 4));
    form.setAttribute("aFold", new InstancedBufferAttribute(new Float32Array(sheets.length * 2), 2));
    const material = new ShaderMaterial({
      uniforms: { ...this.light, uMap: { value: this.atlas }, uFloor: { value: floor } },
      vertexShader: SHEET_SHAPE,
      fragmentShader: SHEET_COLOR,
      side: DoubleSide,
      transparent: floor < 0,
    });
    const mesh = new InstancedMesh(form, material, sheets.length);
    mesh.frustumCulled = false;
    return mesh;
  }

  /** Write the beginning of every section into one large picture. */
  drawAtlas() {
    const dense = matchMedia("(max-width: 1179px)").matches ? 0.5 : 1;
    const share = Math.min(dense, Math.sqrt((4096 * 4096 * 0.9) / (this.sheets.length * CELL[0] * CELL[1])));
    const [width, height] = CELL.map((side) => Math.floor(side * share));
    const columns = Math.floor(4096 / width);
    const canvas = document.createElement("canvas");
    canvas.width = Math.min(columns, this.sheets.length) * width;
    canvas.height = Math.ceil(this.sheets.length / columns) * height;
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.textBaseline = "alphabetic";
    this.sheets.forEach((sheet, index) => {
      const left = (index % columns) * width;
      const top = Math.floor(index / columns) * height;
      context.setTransform(share, 0, 0, share, left, top);
      context.fillStyle = "#000";
      context.font = '700 25px "Source Sans 3", sans-serif';
      const title = wrap(context, sheet.title, 220, 4);
      title.forEach((line, row) => context.fillText(line, 18, 36 + row * 28, 226));
      sheet.titleEnd = (18 + title.length * 28) / CELL[1];
      context.font = '400 14.5px "Source Sans 3", sans-serif';
      const start = 48 + title.length * 28;
      wrap(context, sheet.text, 218, 12).forEach((line, row) => {
        if (start + row * 18 < CELL[1] - 4) context.fillText(line, 18, start + row * 18, 226);
      });
      sheet.cell = [left / canvas.width, top / canvas.height, width / canvas.width, height / canvas.height];
    });
    this.atlas = new CanvasTexture(canvas);
    this.atlas.flipY = false; // the shader counts from the top
    this.atlas.minFilter = LinearMipmapLinearFilter;
    this.atlas.anisotropy = 8;
  }

  addDrawer({ name, title }, x, front, deep) {
    const part = (width, height, depth, at, label) => {
      const mesh = new Mesh(box, new ShaderMaterial({
        uniforms: { ...this.light, uMap: { value: label ?? null }, uLabel: { value: label ? 1 : 0 } },
        vertexShader: WOOD_SHAPE,
        fragmentShader: WOOD_COLOR,
      }));
      mesh.scale.set(width, height, depth);
      mesh.position.set(...at);
      this.drawers.add(mesh);
    };
    const wide = SHEET[0] + 0.1;
    part(0.04, WALL * 0.86, deep, [x - wide / 2, (WALL * 0.86) / 2, front - deep / 2]);
    part(0.04, WALL * 0.86, deep, [x + wide / 2, (WALL * 0.86) / 2, front - deep / 2]);
    part(wide, WALL * 0.86, 0.04, [x, (WALL * 0.86) / 2, front - deep]);
    part(wide + 0.04, WALL, 0.05, [x, WALL / 2, front], this.drawLabel(name, title));
  }

  drawLabel(name, title) {
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 248;
    const context = canvas.getContext("2d");
    context.fillStyle = "#fbf7ee";
    context.fillRect(36, 32, 440, 178);
    context.fillStyle = "#14202f";
    context.textAlign = "center";
    context.font = '700 46px "Source Sans 3", sans-serif';
    const lines = wrap(context, title, 410, 2);
    const small = name && !name.startsWith(title);
    const middle = small ? 154 : 137;
    lines.forEach((line, row) => context.fillText(line, 256, middle + (row - (lines.length - 1) / 2) * 48, 416));
    if (small) {
      context.font = '400 32px "Source Sans 3", sans-serif';
      context.fillText(name, 256, lines.length > 1 ? 78 : 94, 416);
    }
    const texture = new CanvasTexture(canvas);
    texture.flipY = false;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.anisotropy = 8;
    return texture;
  }

  /** Write place and light of a sheet into the instance with this number. */
  put(sheet, index) {
    this.matrixOf(sheet, this.spare ??= new Matrix4());
    this.mesh.setMatrixAt(index, this.spare);
    this.mesh.geometry.attributes.aState.setXYZW(index, sheet.light, sheet.yellow, sheet.titleEnd, 1);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.geometry.attributes.aState.needsUpdate = true;
  }

  matrixOf(sheet, matrix) {
    if (sheet.gone) return matrix.makeScale(0, 0, 0);
    matrix.makeRotationFromQuaternion(this.leaning(sheet));
    return matrix.setPosition(this.standing(sheet, sheet.out, this.spot ??= new Vector3()));
  }

  /** Where the lower edge of a sheet is. It slides in its own plane: straight up it would cut through those in front, because it leans. */
  standing(sheet, higher, at = new Vector3()) {
    const up = REST + RISE * sheet.now + higher;
    return at.set(sheet.x, up * Math.cos(LEAN), sheet.z + up * Math.sin(LEAN));
  }

  /** How much of a sheet looks out above those in front of it, in widths of a sheet. `height` tells how high one stands. */
  seen(number, height) {
    const sheet = this.sheets[number];
    const own = height(sheet);
    let free = SHEET[1] + REST + own - WALL;
    for (let other = number - 1; this.sheets[other]?.drawer === sheet.drawer; other--) {
      free = Math.min(free, own - height(this.sheets[other]) + (this.sheets[other].z - sheet.z) * Math.tan(TURN[0]));
    }
    return free;
  }

  leaning({ turn }) {
    const half = [LEAN / 2, turn / 2];
    const [sinX, cosX, sinY, cosY] = [Math.sin(half[0]), Math.cos(half[0]), Math.sin(half[1]), Math.cos(half[1])];
    return (this.turned ??= new Quaternion()).set(sinX * cosY, cosX * sinY, sinX * sinY, cosX * cosY);
  }

  // Time

  /** True while a sheet is on its way out of its drawer or back. */
  get carrying() {
    return Boolean(this.held && !this.held.rests);
  }

  wake() {
    if (this.frame || !(this.visible || this.carrying) || document.hidden) return;
    this.last = performance.now();
    this.frame = requestAnimationFrame((now) => this.tick(now));
  }

  tick(now) {
    this.frame = null;
    if (!this.visible && !this.carrying) return;
    const passed = Math.min(0.1, Math.max(0, now - this.last) / 1000);
    this.last = now;
    this.slowDown(passed);
    this.sharpness(this.detail);
    for (const tween of this.tweens) tween(passed);
    const moving = this.pose(passed);
    this.shine();
    if (this.carrying) this.carry(passed);
    const landed = this.flights.length ? this.fly(passed) : [];
    this.renderer.render(this.scene, this.camera);
    for (const flight of landed) flight.landed(); // only now, so that the layout is read once
    if (moving || this.tweens.size || this.flights.length || this.carrying) {
      this.frame ??= requestAnimationFrame((next) => this.tick(next));
    } else if (this.detail < 1) { // the picture that stays is a sharp one
      this.sharpness(1);
      this.renderer.render(this.scene, this.camera);
    }
  }

  /** Draw fewer pixels if the graphics can't keep up. */
  slowDown(passed) {
    if (passed > 0.09) return; // a covered window or a busy computer, not slow graphics
    this.pace += (passed - this.pace) * 0.06;
    if (this.pace < 0.03 || this.detail < 0.5) return;
    this.detail *= 0.75;
    this.pace = 0;
  }

  sharpness(share) {
    const ratio = Math.min(devicePixelRatio, 1.75) * share;
    if (this.renderer.getPixelRatio() !== ratio) this.renderer.setPixelRatio(ratio);
  }

  resize() {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    if (!width || !height) return;
    this.renderer.setSize(width, height, false);
    this.sharpness(this.detail);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.room = null;
    this.wake();
  }

  /** Call `step` with a share from 0 to 1 until `seconds` have passed. What an older question has started stops with it. */
  tween(seconds, step) {
    const { run } = this;
    return new Promise((resolve) => {
      let time = 0;
      const tween = (passed) => {
        if (run !== this.run) return this.tweens.delete(tween);
        time += passed;
        const share = clamp(time / seconds);
        step(share, passed);
        if (share === 1) {
          this.tweens.delete(tween);
          resolve();
        }
      };
      this.tweens.add(tween);
      this.wake();
    });
  }

  // Place

  pose(passed) {
    if (!this.size) return false;
    const follow = 1 - Math.exp(-passed * 5);
    const wanted = this.still ? { x: 0, y: 0 } : this.pointer;
    this.tilt.x += (wanted.x - this.tilt.x) * follow;
    this.tilt.y += (wanted.y - this.tilt.y) * follow;
    this.fit();
    const turnX = TURN[0] + this.tilt.y * 0.05;
    this.group.rotation.set(turnX, TURN[1] + this.tilt.x * 0.09, 0);
    this.group.updateMatrixWorld();
    this.halo.rotation.x = -turnX;
    return Math.abs(wanted.x - this.tilt.x) + Math.abs(wanted.y - this.tilt.y) > 0.002;
  }

  /** Find the size and the position in which the index just fills its room. The layout is read four times a second and not for each picture. */
  fit() {
    const now = performance.now();
    if (this.room && now - this.room.at < 250) return;
    const view = this.canvas.getBoundingClientRect();
    const room = this.place.getBoundingClientRect();
    this.room = { at: now };
    const key = [view.width, view.height, room.left - view.left, room.top - view.top, room.width, room.height, ...this.size].join();
    if (key === this.fitted) return;
    this.fitted = key;
    const { group } = this;
    const unit = VIEW / view.height;
    const [wide, deep] = this.size.map((side) => side / 2);
    const corners = [-wide, wide].flatMap((x) => [-deep, deep].flatMap((z) => [[x, 0, z], [x * 1.12, z < 0 ? 1.85 : 0.6, z]]));
    group.rotation.set(TURN[0], TURN[1], 0);
    group.position.set(0, 0, 0);
    group.scale.setScalar(1);
    for (let round = 0; round < 6; round++) {
      group.updateMatrixWorld();
      const seen = corners.map((corner) => {
        const at = new Vector3(...corner).applyMatrix4(group.matrixWorld);
        const near = EYE / (EYE - at.z) / unit;
        return [view.width / 2 + at.x * near, view.height / 2 - at.y * near];
      });
      const [left, right] = [Math.min(...seen.map(([x]) => x)), Math.max(...seen.map(([x]) => x))];
      const [top, bottom] = [Math.min(...seen.map(([, at]) => at)), Math.max(...seen.map(([, at]) => at))];
      group.position.x += (room.left - view.left + room.width / 2 - (left + right) / 2) * unit;
      group.position.y -= (room.top - view.top + room.height / 2 - (top + bottom) / 2) * unit;
      group.scale.multiplyScalar(Math.min(room.width / (right - left), room.height / (bottom - top)));
    }
  }

  shine() {
    const { z, power } = this.lamp;
    this.halo.position.set(0, 1.85, z);
    this.halo.visible = power > 0.01;
    this.light.uPower.value = power;
    this.light.uStrip.value.set(0, 1.85, z).applyMatrix4(this.group.matrixWorld);
    this.light.uAlong.value.set(1, 0, 0).applyQuaternion(this.group.quaternion);
    this.floor.material.uniforms.uStripZ.value = z;
  }

  point(x, y) {
    const view = this.canvas.getBoundingClientRect();
    this.pointer = { x: clamp((x - view.left) / view.width) * 2 - 1, y: clamp((y - view.top) / view.height) * 2 - 1 };
    this.wake();
  }

  /** The number of the sheet at a place on the screen, or null. */
  at(x, y) {
    if (!this.mesh) return null;
    const view = this.canvas.getBoundingClientRect();
    const ray = this.ray ??= new Raycaster();
    ray.setFromCamera(new Vector2(((x - view.left) / view.width) * 2 - 1, 1 - ((y - view.top) / view.height) * 2), this.camera);
    this.mesh.boundingSphere = null; // the sheets have moved
    const hit = ray.intersectObject(this.mesh).find(({ point }) => this.group.worldToLocal(point.clone()).y > WALL * 0.9);
    return hit ? hit.instanceId : null;
  }

  /** Lift the sheet under the pointer until its title can be read, and lay the last one back. */
  touch(index) {
    if (index === this.touched) return;
    const lift = (number, up) => {
      const sheet = this.sheets[number];
      if (!sheet) return;
      const { light, now } = sheet;
      const title = sheet.titleEnd * WRITTEN * SHEET[1] + 0.03;
      const by = up ? Math.min(0.5, Math.max(0.1, title - this.seen(number, ({ to }) => RISE * to))) / RISE : 0;
      this.tween(0.22, (share) => {
        sheet.now = mix(now, sheet.to + by, settle(share));
        sheet.light = mix(light, up ? 1.05 : sheet.lightTo, settle(share));
        this.put(sheet, number);
      });
    };
    lift(this.touched, false);
    lift(index, true);
    this.touched = index;
  }

  // A sheet in the hand

  /** Take a sheet out of its drawer. `page` is the element with its text: it starts where the sheet is, looks like it and grows. */
  take(number, page) {
    if (this.still) return;
    const sheet = this.sheets[number];
    this.copyPrint(sheet, page.querySelector("canvas"));
    this.held = { sheet, number, page, share: 0, way: 1, rests: false };
    this.carry(0);
    this.wake();
  }

  /** The same movement backwards. Resolves when the sheet is in its drawer. */
  async putBack() {
    if (!this.held) return;
    await new Promise((resolve) => {
      Object.assign(this.held, { way: -1, rests: false, resolve });
      this.wake();
    });
  }

  /** Put the sheet back at once, for example because the page was closed. */
  letGo() {
    if (!this.held) return;
    const { sheet, number, page, resolve } = this.held;
    Object.assign(sheet, { out: 0, gone: false });
    this.put(sheet, number);
    this.held = null;
    page.removeAttribute("style");
    resolve?.();
    this.wake();
  }

  /** The print of a sheet, as it looks in the drawer. */
  copyPrint({ cell, yellow, titleEnd }, canvas) {
    const { image } = this.atlas;
    const context = canvas.getContext("2d");
    context.globalCompositeOperation = "source-over";
    context.fillStyle = "#fbf7ee";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#ffd43b";
    if (yellow > 0.5) context.fillRect(canvas.width * 0.045, canvas.width * 0.045, canvas.width * 0.91, canvas.height * titleEnd - canvas.width * 0.045);
    context.globalCompositeOperation = "multiply";
    context.drawImage(image, cell[0] * image.width, cell[1] * image.height, cell[2] * image.width, cell[3] * image.height, 0, 0, canvas.width, canvas.height);
  }

  carry(passed) {
    const { held } = this;
    const { sheet, number, page, way } = held;
    held.share = clamp(held.share + (passed * way) / (way > 0 ? 0.95 : 0.75));
    sheet.out = 0.8 * settle(clamp(held.share / (1.6 * PULL)));
    sheet.gone = held.share >= PULL;
    this.put(sheet, number);
    held.rests = held.share === (way > 0 ? 1 : 0);
    if (held.rests && way < 0) this.letGo();
    else if (held.rests) page.removeAttribute("style"); // it lies where the layout has it, and its letters are sharp
    else if (sheet.gone) this.hold(held, swing((held.share - PULL) / (1 - PULL)));
    else page.style.opacity = 0;
  }

  /** Draw the page where the sheet would be now: the way of a point in the scene to the screen, written as one CSS matrix. */
  hold({ sheet, number, page }, share) {
    const { offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height } = page;
    const view = this.canvas.getBoundingClientRect();
    const { at, turned, scale } = this.between(sheet, sheet.out, { left, top, width }, view, share, { lift: 0, hold: SHEET[1] / 2 });
    const matrix = new Matrix4().set(
      view.width / 2, 0, 0, view.left + view.width / 2 - left,
      0, -view.height / 2, 0, view.top + view.height / 2 - top,
      0, 0, 1, 0,
      0, 0, 0, 1,
    );
    matrix.multiply(this.camera.projectionMatrix).multiply(this.camera.matrixWorldInverse);
    matrix.multiply(new Matrix4().compose(at, turned, new Vector3(scale, scale, scale)));
    matrix.multiply(new Matrix4().set(1 / width, 0, 0, -0.5, 0, -1 / width, 0, SHEET[1], 0, 0, 1, 0, 0, 0, 0, 1));
    matrix.multiplyScalar(1 / matrix.elements[15]);
    for (const [place, value] of [[2, 0], [6, 0], [10, 1], [14, 0]]) matrix.elements[place] = value; // flat on the screen
    const seen = Math.max(0.25, this.seen(number, ({ now, out }) => RISE * now + out));
    const cut = Math.max(0, height - mix(seen, height / width, settle(share)) * width);
    Object.assign(page.style, { opacity: 1, transform: `matrix3d(${matrix.elements.join()})`, transformOrigin: "0 0", willChange: "transform", clipPath: `inset(0 0 ${cut}px 0)` });
    page.style.setProperty("--print", 1 - clamp((share - 0.3) / 0.2));
  }

  /**
   * A moment on the way of a sheet from its drawer to a place on the screen: where it is, how it is turned and how large it is.
   * It goes up by `lift` in between, and the point that moves on the curve is `hold` above its lower edge.
   */
  between(sheet, higher, { left, top, width }, view, share, { lift, hold } = { lift: 1.1, hold: 0 }) {
    const depth = 3;
    const unit = (VIEW / view.height) * ((EYE - depth) / EYE);
    const wide = (width * unit) / SHEET[0];
    const from = this.standing(sheet, higher).applyMatrix4(this.group.matrixWorld);
    const to = new Vector3(
      (left + width / 2 - view.left - view.width / 2) * unit,
      (view.height / 2 - (top - view.top)) * unit - SHEET[1] * wide,
      depth,
    );
    const turned = this.group.quaternion.clone().multiply(this.leaning(sheet));
    from.add(new Vector3(0, hold * this.group.scale.x, 0).applyQuaternion(turned));
    to.y += hold * wide;
    const over = new Vector3().lerpVectors(from, to, 0.4).add(new Vector3(0, lift, 4.5));
    const at = from.lerp(over, share).lerp(over.lerp(to, share), share);
    const scale = mix(this.group.scale.x, wide, share);
    turned.slerp(new Quaternion(), settle(share));
    return { at: at.sub(new Vector3(0, hold * scale, 0).applyQuaternion(turned)), turned, scale };
  }

  // The question

  /** The light goes over the index and finds nothing yet: the answer is still being worked out. */
  async search() {
    this.run++;
    this.tweens.clear();
    this.flights = [];
    if (this.copies) this.copies.count = 0;
    if (this.still || !this.size) return;
    const { run } = this;
    this.aim(() => 0, new Set());
    this.tween(0.7, (share) => this.sheets.forEach((sheet, index) => this.move(sheet, index, swing(share))));
    for (let there = false; run === this.run; there = !there) {
      await this.tween(1.5, (share, passed) => {
        this.lamp.power = Math.min(1, this.lamp.power + 3 * passed);
        this.lamp.z = this.size[1] * 0.6 * (there ? -Math.cos(Math.PI * share) : Math.cos(Math.PI * share));
      });
    }
  }

  aim(share, best) {
    this.touched = null;
    this.sheets.forEach((sheet, index) => {
      const to = share(index);
      const isBest = best.has(index);
      Object.assign(sheet, { from: sheet.now, to, lightFrom: sheet.light, lightTo: isBest ? 1.04 : 0.4 + 0.52 * to ** 1.3, best: isBest, yellowFrom: sheet.yellow });
    });
  }

  move(sheet, index, share) {
    sheet.now = mix(sheet.from, sheet.to, share);
    sheet.light = mix(sheet.lightFrom, sheet.lightTo, clamp(share));
    sheet.yellow = mix(sheet.yellowFrom, sheet.best ? 1 : 0, clamp(share));
    this.put(sheet, index);
  }

  /**
   * Raise every sheet as high as it is similar to the question: `scores` has one number for each section, `best` the numbers of
   * the best sections. Each of those flies to landing(place), and landed(place) is called when it is there.
   */
  async ask(scores, best, { landing, landed }) {
    this.run++;
    this.tweens.clear();
    this.flights = [];
    this.copies.count = 0;
    const { run } = this;
    const top = Math.max(...scores, 0.001);
    this.aim((index) => clamp(scores[index] / top), new Set(best));
    this.pose(1);
    if (!this.still) {
      this.lamp.power = 1;
      this.shine();
      this.fast ??= this.isFast();
      if (!this.fast) this.still = true;
    }
    if (this.still) {
      this.sheets.forEach((sheet, index) => this.move(sheet, index, 1));
      this.lamp = { z: -this.size[1] / 2 - 0.4, power: 0.75 };
      best.forEach((_, place) => landed(place));
      this.wake();
      return;
    }
    const reach = this.size[1] / 2 + 0.5;
    const start = this.lamp.power > 0.5 && Math.abs(this.lamp.z) < reach && this.lamp.z > 0 ? this.lamp.z : reach;
    const PASS = 1.5;
    const UP = 0.75;
    let flown = false;
    await this.tween(PASS + UP, (share) => {
      const time = share * (PASS + UP);
      this.lamp.z = mix(Math.max(start, reach), -reach, swing(clamp(time / PASS)));
      this.sheets.forEach((sheet, index) => {
        const passedAt = this.passes(sheet.z, reach) * PASS;
        const own = clamp((time - passedAt) / UP);
        if (own > 0 && !(sheet.done && own === 1)) this.move(sheet, index, sheet.to > sheet.from ? spring(own) : settle(own));
        sheet.done = own === 1;
      });
      if (!flown && time > PASS * 0.72) {
        flown = true;
        best.forEach((index, place) => this.flights.push({
          sheet: this.sheets[index], index, place, wait: 0.16 * place + 0.1, time: 0, landing: () => landing(place), landed: () => landed(place),
        }));
      }
    });
    if (run !== this.run) return;
    this.tween(0.8, (share) => { this.lamp.power = mix(1, 0.75, share); });
  }

  /** When the light, on its way from front to back, is over this depth. The answer lies between 0 and 1. */
  passes(z, reach) {
    const way = clamp((reach - z) / (2 * reach));
    return way < 0.5 ? Math.cbrt(way / 4) : 1 - Math.cbrt((1 - way) * 2) / 2;
  }

  /**
   * Move the copies of the best sheets from their drawers to the list. Each lands on its place and folds until it is as small
   * as the entry, which then appears on top of it. Returns those that are ready for that.
   */
  fly(passed) {
    const view = this.canvas.getBoundingClientRect();
    const { aState: state, aCell: cells, aFold: folds } = this.copies.geometry.attributes;
    const matrix = new Matrix4();
    let number = 0;
    const arrived = [];
    for (const flight of this.flights) {
      flight.time += passed;
      const { sheet } = flight;
      const time = flight.time - flight.wait;
      if (time <= 0) continue;
      const up = settle(clamp(time / 0.45));
      const away = clamp((time - 0.3) / 0.9);
      const fold = swing(clamp((time - 1.1) / 0.5));
      const goal = flight.landing();
      const width = Math.min(goal.width, WIDEST);
      const { at, turned, scale } = this.between(sheet, up * 0.85, { left: goal.left + (goal.width - width) / 2, top: goal.top, width }, view, swing(away));
      // Closer to the eye and smaller by the same share looks the same, but nothing stands in the way.
      const near = mix(1, 0.5, clamp(away * 5));
      at.set(at.x * near, at.y * near, EYE + (at.z + 0.01 - EYE) * near);
      matrix.compose(at, turned, new Vector3(scale, scale, scale).multiplyScalar(near));
      this.copies.setMatrixAt(number, matrix);
      state.setXYZW(number, 1.04, 1, sheet.titleEnd, 1);
      cells.setXYZW(number, ...sheet.cell);
      folds.setXY(number, fold * Math.max(0, 1 - goal.height / (SHEET[1] * width)), fold * Math.max(0, width / CELL[0] / PRINT - 1));
      number++;
      if (fold === 1 && !flight.told) {
        flight.told = true;
        arrived.push(flight);
      }
      flight.over = time > 1.85; // the entry has covered it by then
    }
    this.flights = this.flights.filter(({ over }) => !over);
    this.copies.count = this.flights.length ? number : 0;
    this.copies.instanceMatrix.needsUpdate = state.needsUpdate = cells.needsUpdate = folds.needsUpdate = true;
    return arrived;
  }
}
