(() => {
  // 行程情境色盤與氛圍定義
  const SCENES = {
    snow: {
      bgTop: [12, 24, 52],
      bgMid: [6, 12, 28],
      bgBot: [3, 6, 14],
      palette: [
        [235, 246, 255], // 雪白
        [186, 230, 253], // 冰藍
        [147, 197, 253], // 靜謐夜藍
        [255, 255, 255]  // 純白細雪
      ],
      mode: 'snow',
      warmGlow: 0
    },
    'onsen-snow': {
      bgTop: [14, 24, 48],
      bgMid: [11, 14, 28],
      bgBot: [14, 10, 12],
      palette: [
        [240, 248, 255], // 雪白
        [251, 191, 36],  // 溫泉燈籠琥珀金
        [253, 186, 116], // 暖橘微光
        [186, 230, 253]  // 冰藍雪點
      ],
      mode: 'onsen-snow',
      warmGlow: 1
    },
    christmas: {
      bgTop: [14, 22, 48],
      bgMid: [7, 11, 24],
      bgBot: [3, 5, 13],
      palette: [
        [253, 224, 132], // 香檳金
        [125, 211, 252], // 六本木冰川藍
        [255, 248, 231], // 暖白聖誕燈
        [251, 176, 92]   // 暖琥珀燈泡
      ],
      mode: 'christmas',
      warmGlow: 0.35
    }
  };

  let rafId = null;
  let userPaused = false;
  let startLoopFn = null;
  let stopLoopFn = null;
  let currentSceneKey = 'christmas';
  let targetScene = SCENES.christmas;

  // 平滑插值用背景色狀態
  const curBg = {
    top: [...SCENES.christmas.bgTop],
    mid: [...SCENES.christmas.bgMid],
    bot: [...SCENES.christmas.bgBot],
    warmGlow: SCENES.christmas.warmGlow
  };

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function buildSceneSprites(palette) {
    const levels = 4; // 0 = 銳利細雪/小光點, 3 = 大光圈散景圓斑
    const size = 96;
    const half = size / 2;

    return palette.map(([r, g, b]) => {
      const sprites = [];
      for (let lv = 0; lv < levels; lv++) {
        const c = document.createElement('canvas');
        c.width = size;
        c.height = size;
        const ctx = c.getContext('2d');
        const t = lv / (levels - 1);

        const outerGrad = ctx.createRadialGradient(half, half, 0, half, half, half);
        outerGrad.addColorStop(0, `rgba(${r},${g},${b},${0.52 - t * 0.24})`);
        outerGrad.addColorStop(0.55, `rgba(${r},${g},${b},${0.22 - t * 0.08})`);
        outerGrad.addColorStop(1, `rgba(${r},${g},${b},0)`);
        ctx.fillStyle = outerGrad;
        ctx.fillRect(0, 0, size, size);

        const discR = half * (0.34 + t * 0.5);
        const discGrad = ctx.createRadialGradient(half, half, discR * 0.08, half, half, discR);
        if (lv === 0) {
          discGrad.addColorStop(0, 'rgba(255,255,255,0.95)');
          discGrad.addColorStop(0.5, `rgba(${r},${g},${b},0.8)`);
          discGrad.addColorStop(1, `rgba(${r},${g},${b},0)`);
        } else {
          discGrad.addColorStop(0, `rgba(${r},${g},${b},${0.32 - t * 0.1})`);
          discGrad.addColorStop(0.75, `rgba(${r},${g},${b},${0.46 - t * 0.12})`);
          discGrad.addColorStop(0.9, `rgba(255,255,255,${0.32 - t * 0.1})`);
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
    let canvas = document.getElementById('bokeh-webgpu-canvas');
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.id = 'bokeh-webgpu-canvas';
      document.body.prepend(canvas);
    }

    const ctx = canvas.getContext('2d');
    const spriteBanks = {
      snow: buildSceneSprites(SCENES.snow.palette),
      'onsen-snow': buildSceneSprites(SCENES['onsen-snow'].palette),
      christmas: buildSceneSprites(SCENES.christmas.palette)
    };

    let w = 0, h = 0, dpr = 1;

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
    window.addEventListener('resize', resize);

    const isMobileInit = Math.min(window.innerWidth, window.innerHeight) < 768;
    const COUNT = isMobileInit ? 110 : 185;
    const particles = [];

    function resetParticle(p, randomY = false) {
      // depth: 0.15 (遠景細點) -> 1.0 (近景大光圈散景)
      p.depth = 0.15 + Math.random() * 0.85;
      p.x = Math.random() * w;
      p.y = randomY ? Math.random() * h : (currentSceneKey === 'christmas' ? h + 20 : -24);
      p.colorIdx = (Math.random() * 4) | 0;
      p.seed = Math.random() * Math.PI * 2;
      p.drift = (Math.random() - 0.5) * 22;
      p.speed = 14 + p.depth * 34 + Math.random() * 14;
      p.isLantern = Math.random() < 0.32;
      p.burst = 0;
      p.vx = 0;
      p.vy = 0;
    }

    for (let i = 0; i < COUNT; i++) {
      const p = {};
      resetParticle(p, true);
      particles.push(p);
    }

    // 輕點空白處柔和星芒彩蛋（滑動頁唔會誤觸）
    let downX = 0, downY = 0;
    window.addEventListener('pointerdown', e => {
      downX = e.clientX;
      downY = e.clientY;
    }, { passive: true });

    window.addEventListener('pointerup', e => {
      if (userPaused || document.hidden) return;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 10) return;
      if (e.target.closest('button, a, input, label, .day-header, .modal-box, .vault-media-box, .d-chip, tr.clickable-row')) return;
      let spawned = 0;
      for (let i = 0; i < particles.length && spawned < 18; i++) {
        const p = particles[i];
        if (p.burst <= 0) {
          const ang = Math.random() * Math.PI * 2;
          const spd = 28 + Math.random() * 58;
          p.x = e.clientX;
          p.y = e.clientY;
          p.vx = Math.cos(ang) * spd;
          p.vy = Math.sin(ang) * spd;
          p.burst = 1.0;
          p.depth = 0.45 + Math.random() * 0.55;
          spawned++;
        }
      }
    }, { passive: true });

    let lastTime = performance.now();

    function render(now) {
      if (userPaused || document.hidden) {
        rafId = null;
        return;
      }

      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) * 0.001));
      lastTime = now;
      const t = now * 0.001;

      // 平滑切換背景底色
      const blend = Math.min(1, dt * 2.4);
      for (let i = 0; i < 3; i++) {
        curBg.top[i] = lerp(curBg.top[i], targetScene.bgTop[i], blend);
        curBg.mid[i] = lerp(curBg.mid[i], targetScene.bgMid[i], blend);
        curBg.bot[i] = lerp(curBg.bot[i], targetScene.bgBot[i], blend);
      }
      curBg.warmGlow = lerp(curBg.warmGlow, targetScene.warmGlow, blend);

      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
      bgGrad.addColorStop(0, `rgb(${curBg.top[0] | 0},${curBg.top[1] | 0},${curBg.top[2] | 0})`);
      bgGrad.addColorStop(0.55, `rgb(${curBg.mid[0] | 0},${curBg.mid[1] | 0},${curBg.mid[2] | 0})`);
      bgGrad.addColorStop(1, `rgb(${curBg.bot[0] | 0},${curBg.bot[1] | 0},${curBg.bot[2] | 0})`);
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      // 溫泉暖光／聖誕地面微光氛圍層
      if (curBg.warmGlow > 0.02) {
        const glowGrad = ctx.createRadialGradient(w * 0.5, h * 0.96, 10, w * 0.5, h * 0.96, Math.max(w, h) * 0.65);
        glowGrad.addColorStop(0, `rgba(251, 168, 52, ${(0.22 * curBg.warmGlow).toFixed(3)})`);
        glowGrad.addColorStop(0.55, `rgba(217, 119, 6, ${(0.08 * curBg.warmGlow).toFixed(3)})`);
        glowGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = glowGrad;
        ctx.fillRect(0, 0, w, h);
      }

      const bank = spriteBanks[currentSceneKey] || spriteBanks.snow;
      ctx.globalCompositeOperation = 'lighter';

      for (let i = 0; i < COUNT; i++) {
        const p = particles[i];

        if (p.burst > 0) {
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.vx *= 0.95;
          p.vy *= 0.95;
          p.burst -= dt * 0.85;
          if (p.burst <= 0) {
            p.burst = 0;
            resetParticle(p, false);
          }
        } else if (currentSceneKey === 'christmas') {
          // 東京聖誕散景：緩慢上浮漂移 + 微閃爍
          p.y -= p.speed * 0.36 * dt;
          p.x += (Math.sin(t * 0.6 + p.seed) * 14 + p.drift * 0.25) * dt;
          if (p.y < -40) {
            p.y = h + 30;
            p.x = Math.random() * w;
          }
        } else if (currentSceneKey === 'onsen-snow' && p.isLantern) {
          // 溫泉暖光粒子：喺畫面下半緩慢漂浮似燈籠反光
          p.y -= p.speed * 0.22 * dt;
          p.x += Math.sin(t * 0.7 + p.seed) * 16 * dt;
          if (p.y < h * 0.35) {
            p.y = h + 24;
            p.x = Math.random() * w;
          }
        } else {
          // 北東北／越後湯澤 3D 飄雪：微風斜落
          p.y += p.speed * dt;
          p.x += (Math.sin(t * 0.85 + p.seed) * 18 + 10 * p.depth) * dt;
          if (p.y > h + 30) {
            p.y = -24;
            p.x = Math.random() * w;
          }
        }

        if (p.x < -50) p.x = w + 40;
        if (p.x > w + 50) p.x = -40;

        // 景深尺寸與模糊級別
        const blurLv = p.depth > 0.84 ? 3 : p.depth > 0.62 ? 2 : p.depth > 0.38 ? 1 : 0;
        const baseR = currentSceneKey === 'christmas'
          ? (6 + p.depth * 24)
          : (currentSceneKey === 'onsen-snow' && p.isLantern ? 8 + p.depth * 22 : 3 + p.depth * 14);
        const radius = p.burst > 0 ? baseR * (0.7 + p.burst * 0.6) : baseR;

        // 邊緣較亮、中央閱讀區略微收斂，確保卡片文字極度清晰
        const nx = Math.abs((p.x / Math.max(1, w)) - 0.5) * 2;
        const edgeBoost = 0.58 + nx * 0.42;
        const twinkle = 0.68 + 0.32 * Math.sin(t * (currentSceneKey === 'christmas' ? 2.8 : 1.6) + p.seed);
        const alpha = clamp(
          (p.burst > 0 ? p.burst * 0.85 : (0.28 + p.depth * 0.44) * edgeBoost * twinkle),
          0.04,
          0.82
        );

        const colorIdx = (currentSceneKey === 'onsen-snow' && p.isLantern)
          ? (p.colorIdx % 2 === 0 ? 1 : 2)
          : p.colorIdx;
        const sprite = bank[colorIdx][blurLv];

        ctx.globalAlpha = alpha;
        ctx.drawImage(sprite, p.x - radius, p.y - radius, radius * 2, radius * 2);

        // 聖誕散景與溫泉暖光保留柔和地面微光倒影
        if ((currentSceneKey === 'christmas' || (currentSceneKey === 'onsen-snow' && p.isLantern)) && p.y > h * 0.62 && p.y < h * 0.94) {
          const distFromFloor = h * 0.96 - p.y;
          const ry = h * 0.96 + distFromFloor * 0.32;
          const rippleX = Math.sin(t * 2.4 + p.seed) * 4;
          ctx.globalAlpha = alpha * 0.28;
          ctx.drawImage(sprite, p.x + rippleX - radius * 1.15, ry - radius * 0.55, radius * 2.3, radius * 1.1);
        }
      }

      // 中央柔和閱讀暗角（令前景真毛玻璃更通透立體）
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      const vig = ctx.createRadialGradient(w * 0.5, h * 0.45, Math.min(w, h) * 0.12, w * 0.5, h * 0.45, Math.max(w, h) * 0.78);
      vig.addColorStop(0, 'rgba(5, 9, 20, 0.26)');
      vig.addColorStop(1, 'rgba(5, 9, 20, 0)');
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, w, h);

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

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stopLoopFn();
      else startLoopFn();
    });

    if (!userPaused && localStorage.getItem('jp2026_eco_mode') !== '1') {
      startLoopFn();
    }
  }

  window.BokehBG = {
    setPaused(paused) {
      userPaused = Boolean(paused);
      if (userPaused && stopLoopFn) stopLoopFn();
      else if (!userPaused && startLoopFn) startLoopFn();
    },
    setSceneForDay(day) {
      let nextKey = 'christmas';
      if ([2, 3, 8].includes(day)) nextKey = 'onsen-snow';
      else if ([4, 5, 6, 7, 9].includes(day)) nextKey = 'snow';
      currentSceneKey = nextKey;
      targetScene = SCENES[nextKey];
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startBokeh);
  } else {
    startBokeh();
  }
})();
