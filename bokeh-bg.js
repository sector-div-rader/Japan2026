// 1. 立即套用深黑底色與卡片磨砂玻璃樣式
function injectBaseStyles() {
  if (document.getElementById("bokeh-bg-style")) return;
  const style = document.createElement("style");
  style.id = "bokeh-bg-style";
  style.textContent = `
    html {
      background: #000000 !important;
    }
    body {
      background: transparent !important;
      position: relative;
    }
    #bg-canvas {
      display: none !important;
    }
    #bokeh-webgpu-canvas {
      position: fixed;
      inset: 0;
      width: 100%;
      height: 100%;
      z-index: -1;
      pointer-events: none;
      display: block;
    }
    header {
      background: rgba(8, 12, 24, 0.55) !important;
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
    }
    .card, .day-card, .focus-hero, .toolbar, .d-chip, .vault-item,
    [class*="card"], [class*="panel"], [class*="box"] {
      background-color: rgba(11, 16, 28, 0.56) !important;
      background-image: none !important;
      backdrop-filter: blur(10px);
      -webkit-backdrop-filter: blur(10px);
    }
    .day-header {
      background: rgba(15, 23, 42, 0.64) !important;
    }
  `;
  document.head.appendChild(style);
}

injectBaseStyles();

function clampVal(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

// 程式即時生成無縫法線與金屬度貼圖
function createFloorTextures(THREE, size = 256) {
  const heightData = new Float32Array(size * size);
  const metalData = new Uint8Array(size * size * 4);

  const hash = (x, y) => {
    const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
    return h - Math.floor(h);
  };
  const tileNoise = (u, v, freq) => {
    const x = u * freq;
    const y = v * freq;
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const x0 = ((ix % freq) + freq) % freq;
    const x1 = (x0 + 1) % freq;
    const y0 = ((iy % freq) + freq) % freq;
    const y1 = (y0 + 1) % freq;
    const a = hash(x0, y0);
    const b = hash(x1, y0);
    const c = hash(x0, y1);
    const d = hash(x1, y1);
    return (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy;
  };

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const n =
        tileNoise(u, v, 4) * 0.50 +
        tileNoise(u, v, 8) * 0.28 +
        tileNoise(u, v, 16) * 0.14 +
        tileNoise(u, v, 32) * 0.08;
      heightData[y * size + x] = n;

      const m = Math.round(clampVal(0.45 + n * 0.55, 0, 1) * 255);
      const idx = (y * size + x) * 4;
      metalData[idx] = m;
      metalData[idx + 1] = m;
      metalData[idx + 2] = m;
      metalData[idx + 3] = 255;
    }
  }

  const normData = new Uint8Array(size * size * 4);
  const strength = 2.6;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const dx = (heightData[y * size + xp] - heightData[y * size + xm]) * strength;
      const dy = (heightData[yp * size + x] - heightData[ym * size + x]) * strength;
      const invLen = 1 / Math.hypot(dx, dy, 1);
      const idx = (y * size + x) * 4;
      normData[idx] = Math.round((-dx * invLen * 0.5 + 0.5) * 255);
      normData[idx + 1] = Math.round((-dy * invLen * 0.5 + 0.5) * 255);
      normData[idx + 2] = Math.round((invLen * 0.5 + 0.5) * 255);
      normData[idx + 3] = 255;
    }
  }

  const normalMap = new THREE.DataTexture(normData, size, size, THREE.RGBAFormat);
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.minFilter = normalMap.magFilter = THREE.LinearFilter;
  normalMap.needsUpdate = true;

  const metalnessMap = new THREE.DataTexture(metalData, size, size, THREE.RGBAFormat);
  metalnessMap.wrapS = metalnessMap.wrapT = THREE.RepeatWrapping;
  metalnessMap.minFilter = metalnessMap.magFilter = THREE.LinearFilter;
  metalnessMap.needsUpdate = true;

  return { normalMap, metalnessMap };
}

async function initWebGPUBokeh(canvas, onRuntimeFail) {
  const [THREE, TSL, bloomMod] = await Promise.all([
    import("three/webgpu"),
    import("three/tsl"),
    import("three/addons/tsl/display/BloomNode.js")
  ]);

  const { bloom } = bloomMod;
  const {
    Fn, attribute, cameraProjectionMatrix, clamp, dot, exp, float,
    fract, length, max, mix, modelViewMatrix, pass, pow, screenUV, sin,
    smoothstep, sqrt, texture, uniform, uv, varying, vec2, vec3, vec4
  } = TSL;

  class BokehParticlesReflection {
    constructor(renderer, scene, camera, normalMap, metalnessMap) {
      this.renderer = renderer;
      this.scene = scene;
      this.camera = camera;
      this.resolution = 0.45;

      this.u = {
        mirror: uniform(0.36),
        rough: uniform(0.14),
        deep: uniform(0.12),
        bump: uniform(0.5),
        metal: uniform(1.0),
        tile: uniform(4.0),
        camY: uniform(camera.position.y),
        flip: uniform(1)
      };

      this.mirrorCam = camera.clone();
      this.target = new THREE.RenderTarget(1, 1, {
        type: THREE.HalfFloatType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        generateMipmaps: false
      });

      const tex = texture(this.target.texture);
      const nTex = texture(normalMap);
      const mTex = texture(metalnessMap);

      const hash2 = Fn(([p]) => {
        const q = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
        return fract(sin(q).mul(43758.5453)).sub(0.5);
      });

      const material = new THREE.MeshBasicNodeMaterial();
      material.transparent = true;
      material.blending = THREE.CustomBlending;
      material.blendSrc = THREE.OneFactor;
      material.blendDst = THREE.OneFactor;
      material.depthWrite = false;
      material.side = THREE.DoubleSide;

      material.colorNode = Fn(() => {
        const s = screenUV;
        const su = vec2(s.x, mix(s.y, float(1).sub(s.y), this.u.flip));
        const tUv = uv().mul(this.u.tile);

        const n1 = nTex.sample(tUv).xy.mul(2).sub(1);
        const n2 = nTex.sample(tUv.mul(2.13).add(vec2(0.37, 0.61))).xy.mul(2).sub(1);
        const bumpN = n1.add(n2.mul(0.5)).mul(this.u.bump);
        const gloss = mix(float(1), mTex.sample(tUv).r, this.u.metal);

        const base = su.add(bumpN.mul(0.05));
        const span = this.u.rough.mul(mix(float(1.6), float(0.25), gloss)).mul(0.06);

        const acc = vec3(0).toVar();
        for (let i = 0; i < 16; i++) {
          const a = (i * 2.399963) % (Math.PI * 2);
          const r = Math.sqrt((i + 0.5) / 16);
          const o = vec2(Math.cos(a) * r, Math.sin(a) * r).add(hash2(s.mul(917).add(float(i * 13))).mul(0.35));
          acc.addAssign(tex.sample(clamp(base.add(o.mul(span)), vec2(0.002), vec2(0.998))).rgb);
        }

        const col = acc.div(16);
        const fade = exp(this.u.camY.mul(this.u.deep).negate());
        const fresnel = pow(float(1).sub(clamp(this.u.camY.div(26), 0, 1)), 1.5).mul(0.45).add(0.55);
        return vec4(col.mul(this.u.mirror).mul(fade).mul(fresnel).mul(gloss), 1);
      })();

      const geo = new THREE.PlaneGeometry(500, 500);
      geo.rotateX(-Math.PI / 2);
      this.mesh = new THREE.Mesh(geo, material);
      this.mesh.frustumCulled = false;
      this.mesh.renderOrder = -1;
      scene.add(this.mesh);
    }

    resize(w, h) {
      const rw = Math.max(1, Math.floor(w * this.resolution));
      const rh = Math.max(1, Math.floor(h * this.resolution));
      if (this.target.width !== rw || this.target.height !== rh) {
        this.target.setSize(rw, rh);
      }
    }

    render() {
      this.mesh.visible = false;
      const p = this.camera.position;
      this.u.camY.value = Math.max(0.05, p.y);
      this.u.flip.value = this.renderer.backend?.isWebGPUBackend ? 0 : 1;

      this.mirrorCam.fov = this.camera.fov;
      this.mirrorCam.aspect = this.camera.aspect;
      this.mirrorCam.near = this.camera.near;
      this.mirrorCam.far = this.camera.far;
      this.mirrorCam.updateProjectionMatrix();

      this.mirrorCam.position.set(p.x, -p.y, p.z);
      const dir = new THREE.Vector3();
      this.camera.getWorldDirection(dir);
      this.mirrorCam.up.set(0, -1, 0);
      this.mirrorCam.lookAt(p.x + dir.x * 10, -p.y - dir.y * 10, p.z + dir.z * 10);
      this.mirrorCam.updateMatrixWorld();

      const prevTarget = this.renderer.getRenderTarget();
      const prevAutoClear = this.renderer.autoClear;
      this.renderer.autoClear = true;
      this.renderer.setRenderTarget(this.target);
      this.renderer.render(this.scene, this.mirrorCam);
      this.renderer.setRenderTarget(prevTarget);
      this.renderer.autoClear = prevAutoClear;
      this.mesh.visible = true;
    }
  }

  class ParticleEmitter {
    constructor(scene, max = 3600) {
      this.max = max;
      this.origin = new THREE.Vector3(0, 2.1, 0);
      this.prevOrigin = this.origin.clone();
      this.vel = new THREE.Vector3();

      this.palette = ["#ff2a6d", "#ff9e3d", "#fff275", "#4fd8ff"];
      this.rgb = this.palette.map((c) => new THREE.Color(c));

      this.rate = 340;
      this.lifeMin = 1.8;
      this.lifeMax = 7.5;
      this.speed = 3.6;
      this.cone = 0.95;
      this.gravity = 8.5;
      this.bounce = 0.6;
      this.friction = 0.95;
      this.inherit = 0.25;
      this.size = 0.052;
      this.twinkle = 0.7;
      this.twinkleRate = 8.5;

      this.u = {
        focus: uniform(34),
        aperture: uniform(0.015),
        bokeh: uniform(0.5),
        halo: uniform(0.5),
        brightness: uniform(3.1)
      };

      this.pos = new Float32Array(max * 3);
      this.v = new Float32Array(max * 3);
      this.age = new Float32Array(max);
      this.life = new Float32Array(max);
      this.seed = new Float32Array(max);
      this.col = new Float32Array(max * 3);
      this.state = new Float32Array(max * 3);

      this.cursor = 0;
      this.carry = 0;
      this.clock = 0;
      this.first = true;

      const geo = new THREE.InstancedBufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
      geo.setAttribute("uv", new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
      geo.setIndex([0, 1, 2, 0, 2, 3]);

      this.posAttr = new THREE.InstancedBufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
      this.colAttr = new THREE.InstancedBufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage);
      this.stateAttr = new THREE.InstancedBufferAttribute(this.state, 3).setUsage(THREE.DynamicDrawUsage);

      geo.setAttribute("aPos", this.posAttr);
      geo.setAttribute("aCol", this.colAttr);
      geo.setAttribute("aState", this.stateAttr);
      geo.instanceCount = max;

      const material = new THREE.MeshBasicNodeMaterial();
      material.transparent = true;
      material.blending = THREE.CustomBlending;
      material.blendSrc = THREE.OneFactor;
      material.blendDst = THREE.OneFactor;
      material.depthWrite = false;
      material.side = THREE.DoubleSide;

      const aPos = attribute("aPos", "vec3");
      const aCol = attribute("aCol", "vec3");
      const aState = attribute("aState", "vec3");
      const q = uv().sub(0.5).mul(2);

      const vpNode = modelViewMatrix.mul(vec4(aPos, 1));
      const vDepth = varying(vpNode.z.negate().max(0.2), "vDepth");
      const vCol = varying(aCol, "vCol");
      const vState = varying(aState, "vState");

      material.vertexNode = Fn(() => {
        const vp = modelViewMatrix.mul(vec4(aPos, 1)).toVar();
        const depth = vp.z.negate().max(0.2);
        const r0 = aState.y;
        const coc = depth.sub(this.u.focus).abs().div(depth).mul(this.u.aperture).mul(420);
        const soft = coc.mul(this.u.bokeh);
        const eb = sqrt(r0.mul(r0).add(soft.mul(soft)));
        const rad = eb.mul(float(1).add(this.u.halo.mul(0.8)));
        vp.xy.addAssign(q.mul(rad));
        return cameraProjectionMatrix.mul(vp);
      })();

      material.colorNode = Fn(() => {
        const depth = vDepth;
        const r0 = vState.y;
        const coc = depth.sub(this.u.focus).abs().div(depth).mul(this.u.aperture).mul(420);
        const soft = coc.mul(this.u.bokeh);
        const eb = sqrt(r0.mul(r0).add(soft.mul(soft)));
        const rad = eb.mul(float(1).add(this.u.halo.mul(0.8)));

        const d = length(q).mul(rad);
        const blur = max(soft.mul(0.32), r0.mul(0.38)).max(0.002);
        const disc = smoothstep(eb.add(blur), eb.sub(blur).max(0), d);
        const rim = smoothstep(eb.mul(0.55), eb, d).mul(0.32).mul(smoothstep(0, 0.04, soft));
        const body = disc.mul(float(0.82).add(rim));

        const k = float(2.2).div(eb.mul(float(0.85).add(this.u.halo.mul(1.5))).max(0.006));
        const glow = exp(d.mul(k).negate()).mul(this.u.halo).mul(0.55);

        const core = r0.div(eb);
        const energy = core.mul(core);
        const alpha = body.add(glow).mul(energy).mul(vState.x).mul(this.u.brightness);
        return vec4(vCol.mul(alpha), 1);
      })();

      this.points = new THREE.Mesh(geo, material);
      this.points.frustumCulled = false;
      scene.add(this.points);
    }

    spawn(origin = this.origin, boost = 1) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % this.max;
      const i3 = i * 3;

      this.pos[i3] = origin.x + (Math.random() - 0.5) * 0.08;
      this.pos[i3 + 1] = origin.y + (Math.random() - 0.5) * 0.08;
      this.pos[i3 + 2] = origin.z + (Math.random() - 0.5) * 0.08;

      const u = Math.random();
      const v = Math.random();
      const theta = u * Math.PI * 2;
      const phi = Math.acos(1 - v * (1 - Math.cos(this.cone)));
      const s = Math.sin(phi);
      const sp = this.speed * (0.45 + Math.random() * 0.95) * boost;

      this.v[i3] = s * Math.cos(theta) * sp + this.vel.x * this.inherit;
      this.v[i3 + 1] = (0.35 + Math.cos(phi) * 0.85) * sp + this.vel.y * this.inherit;
      this.v[i3 + 2] = s * Math.sin(theta) * sp + this.vel.z * this.inherit;

      this.age[i] = 0;
      this.life[i] = this.lifeMin + Math.random() * (this.lifeMax - this.lifeMin);
      this.seed[i] = Math.random() * 100;

      const c = this.rgb[(Math.random() * this.rgb.length) | 0];
      const shade = 0.75 + Math.random() * 0.5;
      this.col[i3] = c.r * shade;
      this.col[i3 + 1] = c.g * shade;
      this.col[i3 + 2] = c.b * shade;

      this.state[i3] = 1;
      this.state[i3 + 1] = this.size * (0.6 + Math.random() * 0.9);
      this.state[i3 + 2] = 0;
    }

    burst(origin = this.origin, count = 260, speed = 6.5) {
      const prev = this.speed;
      this.speed = speed;
      for (let k = 0; k < count; k++) this.spawn(origin, 0.7 + Math.random() * 0.7);
      this.speed = prev;
    }

    update(dt, focusDistance) {
      this.clock += dt;
      this.u.focus.value = focusDistance;

      if (this.first) {
        this.prevOrigin.copy(this.origin);
        this.first = false;
      }
      if (dt > 0) this.vel.subVectors(this.origin, this.prevOrigin).divideScalar(dt);
      this.prevOrigin.copy(this.origin);

      this.carry += this.rate * dt;
      const n = Math.min(this.carry | 0, 260);
      this.carry -= n;
      for (let k = 0; k < n; k++) this.spawn();

      const drag = Math.pow(0.84, dt);
      const t = this.clock;
      const rate = this.twinkleRate;
      const tw = this.twinkle;

      for (let i = 0; i < this.max; i++) {
        const l = this.life[i];
        const i3 = i * 3;
        if (l <= 0) {
          this.state[i3] = 0;
          continue;
        }
        const a = (this.age[i] += dt);
        if (a >= l) {
          this.life[i] = 0;
          this.state[i3] = 0;
          continue;
        }

        let vx = this.v[i3] * drag;
        let vy = (this.v[i3 + 1] - this.gravity * dt) * drag;
        let vz = this.v[i3 + 2] * drag;

        let x = this.pos[i3] + vx * dt;
        let y = this.pos[i3 + 1] + vy * dt;
        let z = this.pos[i3 + 2] + vz * dt;

        if (y < 0) {
          y = -y * this.bounce;
          vy = Math.abs(vy) * this.bounce;
          vx *= this.friction;
          vz *= this.friction;
        }

        this.pos[i3] = x;
        this.pos[i3 + 1] = y;
        this.pos[i3 + 2] = z;
        this.v[i3] = vx;
        this.v[i3 + 1] = vy;
        this.v[i3 + 2] = vz;

        const u = a / l;
        const env = Math.min(1, u * 16) * (1 - u * u);
        const sd = this.seed[i];
        const f = 0.5 + 0.35 * Math.sin(t * rate + sd * 6.283) + 0.15 * Math.sin(t * rate * 2.37 + sd * 19.7);
        this.state[i3] = env * ((1 - tw) + tw * Math.max(0, f));
      }

      this.posAttr.needsUpdate = true;
      this.colAttr.needsUpdate = true;
      this.stateAttr.needsUpdate = true;
    }
  }

  const isPortrait = window.innerHeight > window.innerWidth;
  const renderer = new THREE.WebGPURenderer({
    canvas,
    antialias: false,
    powerPreference: "high-performance"
  });
  await renderer.init();

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.setClearColor(0x000000, 1);
  renderer.toneMapping = THREE.NoToneMapping;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(
    isPortrait ? 30 : 24,
    window.innerWidth / window.innerHeight,
    0.5,
    400
  );
  camera.position.set(0, isPortrait ? 16.5 : 19, isPortrait ? 26 : 30);
  const lookTarget = new THREE.Vector3(0, 1, 0);
  camera.lookAt(lookTarget);

  const { normalMap, metalnessMap } = createFloorTextures(THREE, 256);
  const reflection = new BokehParticlesReflection(renderer, scene, camera, normalMap, metalnessMap);
  reflection.resize(window.innerWidth, window.innerHeight);

  const emitter = new ParticleEmitter(scene, 3600);

  const PipelineClass = THREE.RenderPipeline || THREE.PostProcessing;
  const pipeline = new PipelineClass(renderer);
  const scenePass = pass(scene, camera);
  const sceneColor = scenePass.getTextureNode("output");
  const bloomNode = bloom(sceneColor, 0.48, 0.4, 0);
  const lit = sceneColor.add(bloomNode);

  const uPale = uniform(0.3);
  const uExposure = uniform(1.12);
  pipeline.outputNode = Fn(() => {
    const rgb = lit.rgb.mul(uExposure);
    const luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
    const kept = rgb.div(float(1).add(luma));
    const each = vec3(1).sub(exp(rgb.negate()));
    return vec4(mix(kept, each, uPale), 1);
  })();

  let focus = camera.position.distanceTo(emitter.origin);

  for (let i = 0; i < 180; i++) {
    const t = i * 0.016;
    emitter.origin.set(Math.sin(t * 0.7) * 5.2, 2.0, Math.sin(t * 1.4) * 3.4);
    emitter.update(0.016, focus);
  }

  // 立即執行首幀渲染測試，確保著色器成功編譯才繼續
  reflection.render();
  pipeline.render();

  const raycaster = new THREE.Raycaster();
  const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -2.1);
  const pointerNdc = new THREE.Vector2();
  const hitPoint = new THREE.Vector3();
  let pointerActiveUntil = 0;
  let downX = 0, downY = 0, downTime = 0;

  function updateEmitterFromClient(clientX, clientY) {
    pointerNdc.x = (clientX / window.innerWidth) * 2 - 1;
    pointerNdc.y = -(clientY / window.innerHeight) * 2 + 1;
    raycaster.setFromCamera(pointerNdc, camera);
    if (raycaster.ray.intersectPlane(floorPlane, hitPoint)) {
      const limitX = isPortrait ? 6.5 : 10;
      const limitZ = isPortrait ? 6.5 : 8;
      emitter.origin.x = clampVal(hitPoint.x, -limitX, limitX);
      emitter.origin.z = clampVal(hitPoint.z, -limitZ, limitZ);
      emitter.origin.y = 2.1;
    }
  }

  window.addEventListener("pointerdown", (e) => {
    downX = e.clientX;
    downY = e.clientY;
    downTime = performance.now();
    if (e.pointerType === "mouse") {
      pointerActiveUntil = performance.now() + 2500;
      updateEmitterFromClient(e.clientX, e.clientY);
    }
  }, { passive: true });

  window.addEventListener("pointermove", (e) => {
    if (e.pointerType === "mouse") {
      pointerActiveUntil = performance.now() + 2500;
      updateEmitterFromClient(e.clientX, e.clientY);
    } else {
      const nx = (e.clientX / window.innerWidth) * 2 - 1;
      emitter.origin.x += (nx * 4.5 - emitter.origin.x) * 0.08;
    }
  }, { passive: true });

  window.addEventListener("pointerup", (e) => {
    const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
    const elapsed = performance.now() - downTime;
    if (moved < 12 && elapsed < 350) {
      pointerActiveUntil = performance.now() + 2200;
      updateEmitterFromClient(e.clientX, e.clientY);
      emitter.burst(emitter.origin, 260, 6.5);
    }
  }, { passive: true });

  window.addEventListener("resize", () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const portrait = h > w;
    camera.fov = portrait ? 30 : 24;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    reflection.resize(w, h);
  });

  let prevTime = performance.now();
  let simTime = 3.0;
  let failed = false;

  renderer.setAnimationLoop((now) => {
    if (failed) return;
    try {
      const dt = Math.min(0.05, Math.max(0.001, (now - prevTime) * 0.001));
      prevTime = now;
      simTime += dt;

      const portrait = window.innerHeight > window.innerWidth;
      const baseZ = portrait ? 25.5 : 29.5;
      const baseY = portrait ? 15.8 : 18.5;
      camera.position.x = Math.sin(simTime * 0.28) * (portrait ? 2.2 : 3.5);
      camera.position.y = baseY + Math.sin(simTime * 0.37) * 2.2;
      camera.position.z = baseZ + Math.cos(simTime * 0.31) * 4.2;
      camera.lookAt(lookTarget);

      if (now > pointerActiveUntil) {
        const spanX = portrait ? 5.6 : 8.5;
        const spanZ = portrait ? 4.8 : 6.0;
        const tx = Math.sin(simTime * 0.65) * spanX;
        const tz = Math.sin(simTime * 1.3) * spanZ;
        emitter.origin.x += (tx - emitter.origin.x) * Math.min(1, dt * 3.5);
        emitter.origin.z += (tz - emitter.origin.z) * Math.min(1, dt * 3.5);
        emitter.origin.y = 2.0 + Math.sin(simTime * 1.1) * 0.25;
      }

      const targetFocus = camera.position.distanceTo(emitter.origin);
      focus += (targetFocus - focus) * Math.min(1, 6 * dt);

      emitter.update(dt, focus);
      reflection.render();
      pipeline.render();
    } catch (e) {
      failed = true;
      renderer.setAnimationLoop(null);
      if (onRuntimeFail) onRuntimeFail(e);
    }
  });
}

// 升級版高擬真 3D 散景＋地面波紋倒影後備引擎（任何裝置 100% 順暢顯示）
function initFallbackBokeh(oldCanvas) {
  const canvas = document.createElement("canvas");
  canvas.id = "bokeh-webgpu-canvas";
  oldCanvas.replaceWith(canvas);

  const ctx = canvas.getContext("2d");
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let w = 0, h = 0;
  const resize = () => {
    w = window.innerWidth;
    h = window.innerHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  window.addEventListener("resize", resize);

  const colors = [[255, 42, 109], [255, 158, 61], [255, 242, 117], [79, 216, 255]];
  const max = 950;
  const pts = Array.from({ length: max }, () => ({
    x: (Math.random() - 0.5) * 14,
    y: Math.random() * 6,
    z: (Math.random() - 0.5) * 14,
    vx: (Math.random() - 0.5) * 3.2,
    vy: 1.5 + Math.random() * 4.5,
    vz: (Math.random() - 0.5) * 3.2,
    life: 1.5 + Math.random() * 4.5,
    age: Math.random() * 4.5,
    c: colors[(Math.random() * 4) | 0],
    seed: Math.random() * 6.28
  }));

  function spawnOne(p, ox, oy, oz, boost = 1) {
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(1 - Math.random() * 0.42);
    const sp = (2.4 + Math.random() * 3.4) * boost;
    p.x = ox + (Math.random() - 0.5) * 0.15;
    p.y = oy + (Math.random() - 0.5) * 0.15;
    p.z = oz + (Math.random() - 0.5) * 0.15;
    p.vx = Math.sin(phi) * Math.cos(theta) * sp;
    p.vy = (0.45 + Math.cos(phi) * 0.85) * sp;
    p.vz = Math.sin(phi) * Math.sin(theta) * sp;
    p.age = 0;
    p.life = 1.8 + Math.random() * 4.5;
  }

  let burstQueue = 0;
  let burstX = 0, burstZ = 0;
  window.addEventListener("pointerup", (e) => {
    burstX = ((e.clientX / Math.max(1, w)) - 0.5) * 10;
    burstZ = ((e.clientY / Math.max(1, h)) - 0.5) * 8;
    burstQueue = 180;
  }, { passive: true });

  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - last) * 0.001);
    last = now;
    const t = now * 0.001;

    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = "rgba(0, 0, 0, 0.36)";
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = "lighter";

    const ex = Math.sin(t * 0.65) * 4.8;
    const ey = 2.0 + Math.sin(t * 1.1) * 0.25;
    const ez = Math.sin(t * 1.3) * 4.2;
    const camZ = 24 + Math.cos(t * 0.31) * 3.5;
    const focusDist = camZ - ez;
    const floorY = h * 0.64;

    for (let i = 0; i < max; i++) {
      const p = pts[i];
      p.age += dt;
      if (p.age >= p.life) {
        if (burstQueue > 0) {
          burstQueue--;
          spawnOne(p, burstX, 2.0, burstZ, 1.45);
        } else {
          spawnOne(p, ex, ey, ez, 1);
        }
      }

      p.vy -= 8.2 * dt;
      p.vx *= 0.992;
      p.vz *= 0.992;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;

      if (p.y < 0) {
        p.y = -p.y * 0.6;
        p.vy = Math.abs(p.vy) * 0.6;
        p.vx *= 0.95;
        p.vz *= 0.95;
      }

      const depth = camZ - p.z;
      if (depth <= 2) continue;

      const fovScale = (Math.min(w, h) * 1.25) / depth;
      const sx = w * 0.5 + p.x * fovScale;
      const sy = floorY - p.y * fovScale;

      const u = p.age / p.life;
      const env = Math.min(1, u * 14) * (1 - u * u);
      const twinkle = 0.6 + 0.4 * Math.sin(t * 8.5 + p.seed * 6.28);
      const coc = clampVal(Math.abs(depth - focusDist) * 1.45 + 1.4, 1.4, 28);
      const energy = (22 / (coc * coc + 8)) * env * twinkle;
      if (energy < 0.015) continue;

      const [r, g, b] = p.c;
      const a = Math.min(0.9, energy);

      // 實體光斑（含真實鏡頭光圈外亮環）
      const grad = ctx.createRadialGradient(sx, sy, 0, sx, sy, coc);
      grad.addColorStop(0, `rgba(${r},${g},${b},${a * 0.85})`);
      grad.addColorStop(0.68, `rgba(${r},${g},${b},${a * 0.95})`);
      grad.addColorStop(0.88, `rgba(255,255,255,${a * 0.55})`);
      grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(sx, sy, coc, 0, Math.PI * 2);
      ctx.fill();

      // 地面金屬波紋倒影（y > 0 的粒子在地面下方產生鏡像倒影）
      if (p.y > 0.05 && p.y < 7) {
        const rippleX = Math.sin(p.y * 5 + t * 4 + p.seed) * (3 + p.y * 1.5);
        const ry = floorY + p.y * fovScale * 0.88;
        const rCoc = coc * 1.25;
        const rAlpha = a * 0.34 * Math.exp(-p.y * 0.25);
        if (rAlpha > 0.01) {
          const rGrad = ctx.createRadialGradient(sx + rippleX, ry, 0, sx + rippleX, ry, rCoc);
          rGrad.addColorStop(0, `rgba(${r},${g},${b},${rAlpha})`);
          rGrad.addColorStop(1, `rgba(${r},${g},${b},0)`);
          ctx.fillStyle = rGrad;
          ctx.beginPath();
          ctx.arc(sx + rippleX, ry, rCoc, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

async function boot() {
  let canvas = document.getElementById("bokeh-webgpu-canvas");
  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.id = "bokeh-webgpu-canvas";
    document.body.prepend(canvas);
  }
  try {
    await initWebGPUBokeh(canvas, (err) => {
      console.warn("WebGPU runtime fallback:", err);
      initFallbackBokeh(canvas);
    });
  } catch (err) {
    console.warn("WebGPU bokeh fallback activated:", err);
    initFallbackBokeh(canvas);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}
