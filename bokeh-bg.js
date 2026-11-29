(() => {
  const PALETTE = [
    [255, 42, 109],   // 玫紅
    [255, 158, 61],   // 暖橙
    [255, 242, 117],  // 金黃
    [79, 216, 255]    // 冰藍
  ];

  let rafId = null;
  let userPaused = false;
  let startLoopFn = null;
  let stopLoopFn = null;

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function buildBokehSprites() {
    const levels = 5;
    const size = 128;
    const half = size / 2;

    return PALETTE.map(([r, g, b]) => {
      const sprites = [];
      for (let lv = 0; lv < levels; lv++) {
        const c = document.createElement("canvas");
        c.width = size;
        c.height = size;
        const ctx = c.getContext("2d");
        const t = lv / (levels - 1);

        const outerGrad = ctx.createRadialGradient(half, half, 0, half, half, half);
        outerGrad.addColorStop(0, `rgba(${r},${g},${b},${0.55 - t * 0.25})`);
        outerGrad.addColorStop(0.55, `rgba(${r},${g},${b},${0.28 - t * 0.08})`);
        outerGrad.addColorStop(1, `rgba(${r},${g},${b},0)`);
        ctx.fillStyle = outerGrad;
        ctx.fillRect(0, 0, size, size);

        const discR = half * (0.38 + t * 0.48);
        const discGrad = ctx.createRadialGradient(half, half, discR * 0.1, half, half, discR);
        if (lv === 0) {
          discGrad.addColorStop(0, `rgba(255,255,255,0.95)`);
          discGrad.addColorStop(0.45, `rgba(${r},${g},${b},0.85)`);
          discGrad.addColorStop(1, `rgba(${r},${g},${b},0)`);
        } else {
          discGrad.addColorStop(0, `rgba(${r},${g},${b},${0.36 - t * 0.12})`);
          discGrad.addColorStop(0.72, `rgba(${r},${g},${b},${0.52 - t * 0.1})`);
          discGrad.addColorStop(0.88, `rgba(255,255,255,${0.42 - t * 0.12})`);
          discGrad.addColorStop(0.96, `rgba(${r},${g},${b},0.35)`);
          discGrad.addColorStop(1, `rgba(${r},${g},${b},0)`);
        }
        ctx.fillStyle = discGrad;
        ctx.beginPath();
        ctx.arc(half, half, discR, 0, Math.PI * 2);
        ctx.fill();

        sprites.push(c);
      }
      return sprites;
    });
  }

  function startBokeh() {
    let canvas = document.getElementById("bokeh-webgpu-canvas");
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.id = "bokeh-webgpu-canvas";
      document.body.prepend(canvas);
    }

    canvas.style.position = "fixed";
    canvas.style.inset = "0";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.zIndex = "0";
    canvas.style.pointerEvents = "none";
    canvas.style.display = "block";

    document.querySelectorAll("header, .container").forEach((el) => {
      el.style.position = "relative";
      el.style.zIndex = "1";
    });

    const ctx = canvas.getContext("2d");
    const spriteBank = buildBokehSprites();

    let w = 0;
    let h = 0;
    let dpr = 1;

    function resize() {
      w = window.innerWidth;
      h = window.innerHeight;
      const isMobile = Math.min(w, h) < 768;
      dpr = Math.min(window.devicePixelRatio || 1, isMobile ? 1.5 : 2);
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    resize();
    window.addEventListener("resize", resize);

    // 手機自動減量粒子以節省零下雪地電量，桌面保持豐富層次
    const isMobileInit = Math.min(window.innerWidth, window.innerHeight) < 768;
    const MAX_PARTICLES = isMobileInit ? 220 : 420;
    const particles = [];

    function spawnParticle(p, ox, oy, oz, boost = 1) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(1 - Math.random() * 0.48);
      const speed = (2.6 + Math.random() * 3.8) * boost;

      p.x = ox + (Math.random() - 0.5) * 0.16;
      p.y = oy + (Math.random() - 0.5) * 0.12;
      p.z = oz + (Math.random() - 0.5) * 0.16;

      p.vx = Math.sin(phi) * Math.cos(theta) * speed;
      p.vy = (0.55 + Math.cos(phi) * 0.95) * speed;
      p.vz = Math.sin(phi) * Math.sin(theta) * speed;

      p.age = 0;
      p.life = 2.0 + Math.random() * 4.8;
      p.colorIdx = (Math.random() * PALETTE.length) | 0;
      p.baseSize = 0.08 + Math.random() * 0.09;
      p.seed = Math.random() * Math.PI * 2;
    }

    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = {};
      spawnParticle(
        p,
        (Math.random() - 0.5) * 9,
        1.5 + Math.random() * 3,
        (Math.random() - 0.5) * 8,
        0.9
      );
      p.age = Math.random() * p.life;
      particles.push(p);
    }

    // 修正：記錄按下座標，只有真正輕點（位移 < 10px）才觸發光斑爆發，滑動頁面唔再誤觸
    let burstLeft = 0;
    let burstX = 0;
    let burstZ = 0;
    let downX = 0;
    let downY = 0;

    window.addEventListener(
      "pointerdown",
      (e) => {
        downX = e.clientX;
        downY = e.clientY;
      },
      { passive: true }
    );

    window.addEventListener(
      "pointerup",
      (e) => {
        if (userPaused || document.hidden) return;
        const dist = Math.hypot(e.clientX - downX, e.clientY - downY);
        if (dist > 10) return;
        if (e.target.closest("button, a, input, label, .day-header, .modal-box, .vault-media-box, .d-chip, tr.clickable-row")) return;
        burstX = (e.clientX / Math.max(1, w) - 0.5) * 11;
        burstZ = (e.clientY / Math.max(1, h) - 0.5) * 9;
        burstLeft = isMobileInit ? 70 : 120;
      },
      { passive: true }
    );

    let lastTime = performance.now();

    function render(now) {
      if (userPaused || document.hidden) {
        rafId = null;
        return;
      }

      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) * 0.001));
      lastTime = now;
      const t = now * 0.001;

      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      const bgGrad = ctx.createRadialGradient(w * 0.5, h * 0.35, 20, w * 0.5, h * 0.5, Math.max(w, h) * 0.85);
      bgGrad.addColorStop(0, "#0b1328");
      bgGrad.addColorStop(0.55, "#050914");
      bgGrad.addColorStop(1, "#02040a");
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      const isPortrait = h > w;
      const spanX = isPortrait ? 4.4 : 7.5;
      const spanZ = isPortrait ? 4.2 : 5.8;
      const ex = Math.sin(t * 0.65) * spanX;
      const ey = 1.9 + Math.sin(t * 1.15) * 0.25;
      const ez = Math.sin(t * 1.3) * spanZ;

      const camX = Math.sin(t * 0.26) * (isPortrait ? 1.4 : 2.5);
      const camZ = (isPortrait ? 21 : 24) + Math.cos(t * 0.31) * 3.2;
      const focusDist = camZ - ez;
      const floorY = h * 0.66;
      const fovScaleBase = Math.min(w, h) * (isPortrait ? 1.38 : 1.25);

      ctx.globalCompositeOperation = "lighter";

      for (let i = 0; i < MAX_PARTICLES; i++) {
        const p = particles[i];
        p.age += dt;
        if (p.age >= p.life) {
          if (burstLeft > 0) {
            burstLeft--;
            spawnParticle(p, burstX, 2.0, burstZ, 1.45);
          } else {
            spawnParticle(p, ex, ey, ez, 1.0);
          }
        }

        p.vy -= 8.4 * dt;
        p.vx *= 0.992;
        p.vz *= 0.992;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;

        if (p.y < 0) {
          p.y = -p.y * 0.6;
          p.vy = Math.abs(p.vy) * 0.6;
          p.vx *= 0.94;
          p.vz *= 0.94;
        }

        const depth = camZ - p.z;
        if (depth <= 2.5) continue;

        const scale = fovScaleBase / depth;
        const sx = w * 0.5 + (p.x - camX) * scale;
        const sy = floorY - p.y * scale;

        if (sx < -80 || sx > w + 80 || sy < -80 || sy > h + 80) continue;

        const u = p.age / p.life;
        const env = Math.min(1, u * 14) * (1 - u * u);
        const twinkle = 0.62 + 0.38 * Math.sin(t * 8.2 + p.seed);

        const defocus = Math.abs(depth - focusDist);
        const coc = clamp(defocus * 1.65 + p.baseSize * scale * 0.55, 4, 42);
        const blurLevel = clamp(Math.floor((defocus / 9.5) * 4.99), 0, 4);
        const sprite = spriteBank[p.colorIdx][blurLevel];

        const energy = clamp((13 / (coc * 0.65 + 7)) * env * twinkle, 0.04, 0.95);

        ctx.globalAlpha = energy;
        ctx.drawImage(sprite, sx - coc, sy - coc, coc * 2, coc * 2);

        if (p.y > 0.02 && p.y < 7.5) {
          const ry = floorY + p.y * scale * 0.86;
          if (ry < h + 80) {
            const rippleX = Math.sin(p.y * 4.5 + t * 3.8 + p.seed) * (3 + p.y * 1.6);
            const rCoc = coc * 1.25;
            const rAlpha = energy * 0.42 * Math.exp(-p.y * 0.24);
            if (rAlpha > 0.02) {
              ctx.globalAlpha = rAlpha;
              ctx.drawImage(sprite, sx + rippleX - rCoc, ry - rCoc, rCoc * 2, rCoc * 2);
            }
          }
        }
      }

      ctx.globalAlpha = 1;
      rafId = requestAnimationFrame(render);
    }

    startLoopFn = () => {
      if (userPaused || document.hidden || rafId !== null) return;
      lastTime = performance.now();
      rafId = requestAnimationFrame(render);
    };

    stopLoopFn = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) stopLoopFn();
      else startLoopFn();
    });

    if (!userPaused && localStorage.getItem("jp2026_eco_mode") !== "1") {
      startLoopFn();
    }
  }

  window.BokehBG = {
    setPaused(paused) {
      userPaused = Boolean(paused);
      if (userPaused && stopLoopFn) stopLoopFn();
      else if (!userPaused && startLoopFn) startLoopFn();
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startBokeh);
  } else {
    startBokeh();
  }
})();
