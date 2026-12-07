// =========================================================
// 0. 觸覺回饋 (Android 輕微震動) 與 Screen Wake Lock 防熄芒
// =========================================================
function haptic(ms = 10) {
  try {
    if (navigator.vibrate) navigator.vibrate(ms);
  } catch (e) {}
}

let wakeLockSentinel = null;

function setWakeHintUI(active) {
  const h1 = document.getElementById('jpWakeHint');
  const h2 = document.getElementById('scanWakeHint');
  if (h1) h1.classList.toggle('active', active);
  if (h2) h2.classList.toggle('active', active);
}

async function requestWakeLock() {
  if (!('wakeLock' in navigator)) return;
  try {
    if (wakeLockSentinel) return;
    wakeLockSentinel = await navigator.wakeLock.request('screen');
    setWakeHintUI(true);
    wakeLockSentinel.addEventListener('release', () => {
      wakeLockSentinel = null;
      setWakeHintUI(false);
    });
  } catch (err) {
    setWakeHintUI(false);
  }
}

async function releaseWakeLock() {
  try {
    if (wakeLockSentinel) {
      await wakeLockSentinel.release();
      wakeLockSentinel = null;
    }
  } catch (err) {}
  setWakeHintUI(false);
}

document.addEventListener('visibilitychange', () => {
  const anyModalOpen =
    document.getElementById('jpModal')?.classList.contains('open') ||
    document.getElementById('scanModal')?.classList.contains('open');
  if (!document.hidden && anyModalOpen) {
    requestWakeLock();
  }
});

// =========================================================
// 1. 純離線 ISO/IEC 18004 QR Code 生成器 (零外部依賴，支援 UTF-8/網址/編號)
// =========================================================
const QRGen = (() => {
  const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x; LOG[x] = i;
    x <<= 1; if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

  function polyMul(p, q) {
    const r = new Uint8Array(p.length + q.length - 1);
    for (let i = 0; i < p.length; i++)
      for (let j = 0; j < q.length; j++)
        r[i + j] ^= EXP[LOG[p[i]] + LOG[q[j]]];
    return r;
  }
  function rsCompute(data, ecLen) {
    let g = new Uint8Array([1]);
    for (let i = 0; i < ecLen; i++) g = polyMul(g, new Uint8Array([1, EXP[i]]));
    const res = new Uint8Array(data.length + ecLen);
    res.set(data);
    for (let i = 0; i < data.length; i++) {
      const coef = res[i];
      if (coef !== 0) {
        for (let j = 0; j < g.length; j++) res[i + j] ^= EXP[LOG[g[j]] + LOG[coef]];
      }
    }
    return res.slice(data.length);
  }

  const VERSIONS = [
    null,
    { size: 21, dataBytes: 19, ecPerBlock: 7, blocks: 1, align: [] },
    { size: 25, dataBytes: 34, ecPerBlock: 10, blocks: 1, align: [18] },
    { size: 29, dataBytes: 55, ecPerBlock: 15, blocks: 1, align: [22] },
    { size: 33, dataBytes: 80, ecPerBlock: 20, blocks: 1, align: [26] },
    { size: 37, dataBytes: 108, ecPerBlock: 26, blocks: 1, align: [30] },
    { size: 41, dataBytes: 136, ecPerBlock: 18, blocks: 2, align: [34] }
  ];

  function encode(text) {
    const bytes = new TextEncoder().encode(text);
    let ver = 1;
    while (ver <= 6 && bytes.length > VERSIONS[ver].dataBytes - 2) ver++;
    if (ver > 6) throw new Error('文字過長（最多 134 位元組），建議改用截圖上傳');

    const cfg = VERSIONS[ver];
    const bits = [];
    const pushBits = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1); };
    pushBits(0b0100, 4);
    pushBits(bytes.length, 8);
    bytes.forEach(b => pushBits(b, 8));
    pushBits(0, Math.min(4, cfg.dataBytes * 8 - bits.length));
    while (bits.length % 8 !== 0) bits.push(0);

    const codewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0; for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      codewords.push(b);
    }
    let padToggle = 0;
    while (codewords.length < cfg.dataBytes) {
      codewords.push(padToggle ? 0x11 : 0xEC);
      padToggle ^= 1;
    }

    let finalBytes = [];
    if (cfg.blocks === 1) {
      const ec = rsCompute(new Uint8Array(codewords), cfg.ecPerBlock);
      finalBytes = [...codewords, ...ec];
    } else {
      const half = cfg.dataBytes / 2;
      const b1 = codewords.slice(0, half), b2 = codewords.slice(half);
      const e1 = rsCompute(new Uint8Array(b1), cfg.ecPerBlock);
      const e2 = rsCompute(new Uint8Array(b2), cfg.ecPerBlock);
      for (let i = 0; i < half; i++) finalBytes.push(b1[i], b2[i]);
      for (let i = 0; i < cfg.ecPerBlock; i++) finalBytes.push(e1[i], e2[i]);
    }

    const N = cfg.size;
    const grid = Array.from({ length: N }, () => new Int8Array(N));
    const resv = Array.from({ length: N }, () => new Uint8Array(N));

    const setMod = (r, c, dark) => {
      if (r >= 0 && r < N && c >= 0 && c < N) { grid[r][c] = dark ? 1 : -1; resv[r][c] = 1; }
    };
    const drawFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
          const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
          setMod(r0 + dr, c0 + dc, inOuter && (onBorder || inCenter));
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, N - 7);
    drawFinder(N - 7, 0);

    for (let i = 8; i < N - 8; i++) {
      setMod(6, i, i % 2 === 0);
      setMod(i, 6, i % 2 === 0);
    }
    cfg.align.forEach(pos => {
      for (let dr = -2; dr <= 2; dr++)
        for (let dc = -2; dc <= 2; dc++)
          setMod(pos + dr, pos + dc, Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0));
    });
    setMod(N - 8, 8, true);

    for (let i = 0; i < 9; i++) { resv[8][i] = 1; resv[i][8] = 1; }
    for (let i = 0; i < 8; i++) { resv[8][N - 1 - i] = 1; resv[N - 1 - i][8] = 1; }

    let bitIdx = 0;
    const totalBits = finalBytes.length * 8;
    let upward = true;
    for (let col = N - 1; col >= 1; col -= 2) {
      if (col === 6) col--;
      for (let step = 0; step < N; step++) {
        const r = upward ? N - 1 - step : step;
        for (let dc = 0; dc < 2; dc++) {
          const c = col - dc;
          if (!resv[r][c]) {
            let bit = 0;
            if (bitIdx < totalBits) {
              bit = (finalBytes[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
              bitIdx++;
            }
            if ((r + c) % 2 === 0) bit ^= 1;
            grid[r][c] = bit ? 1 : -1;
          }
        }
      }
      upward = !upward;
    }

    const fmt = 0x77C4;
    const fBits = Array.from({ length: 15 }, (_, i) => (fmt >> i) & 1);
    const c1 = [[0,8],[1,8],[2,8],[3,8],[4,8],[5,8],[7,8],[8,8],[8,7],[8,5],[8,4],[8,3],[8,2],[8,1],[8,0]];
    const c2 = [[8,N-1],[8,N-2],[8,N-3],[8,N-4],[8,N-5],[8,N-6],[8,N-7],[8,N-8],[N-7,8],[N-6,8],[N-5,8],[N-4,8],[N-3,8],[N-2,8],[N-1,8]];
    for (let i = 0; i < 15; i++) {
      grid[c1[i][0]][c1[i][1]] = fBits[i] ? 1 : -1;
      grid[c2[i][0]][c2[i][1]] = fBits[i] ? 1 : -1;
    }

    const scale = 9, quiet = 4;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = (N + quiet * 2) * scale;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#000000';
    for (let r = 0; r < N; r++)
      for (let c = 0; c < N; c++)
        if (grid[r][c] === 1) ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
    return canvas.toDataURL('image/png');
  }
  return { encode };
})();

// =========================================================
// 2. IndexedDB 離線預約編號與 QR/圖片儲存庫（預載截圖確認碼）
// =========================================================
const PRESET_VAULT_ITEMS = [
  { id: 'v_flight', title: '✈️ 航班｜Jetstar GK028 (12/14 01:10) & GK027 (12/25 19:30)', placeholder: '輸入 Jetstar 6位數訂位代號 (PNR) 或電子機票號...', defaultCode: '', custom: false },
  { id: 'v_jrpass', title: '🚄 JR Pass｜NEW JR EAST PASS 東北 10日券 (12/14–12/23)', placeholder: '輸入 Eki-net 取票碼 / QR 兌換編號...', defaultCode: '', custom: false },
  { id: 'v_d1_aomori', title: '🏨 Day 1 住宿｜青森大和ROYNET酒店（12/14 入住・14:00起）', placeholder: '參考編號...', defaultCode: '2611271515541356963', custom: false },
  { id: 'v_d1_dinner', title: '🍢 Day 1 晚餐｜助六 青森站前店（12/14 20:45・¥5,500套餐已付）', placeholder: '預訂編號...', defaultCode: 'UN72JT936J', custom: false },
  { id: 'v_d2_bus', title: '🚌 Day 2 巴士｜WILLER「はっこうだ号 2便」（12/15 08:10 青森站發・1號車）', placeholder: 'WILLER 預約編號...', defaultCode: '44995717', custom: false },
  { id: 'v_aomoriya', title: '🏮 Day 2–3 青森屋｜陸奧祭屋 21:00 (D20/D21) & 專車/餐飲ID', placeholder: '表演預約編號...', defaultCode: '64189-22436-b0ab3-88963-f8｜專車6019364/6021712/6021774/6023100｜餐飲6021761/6025466/6023023', custom: false },
  { id: 'v_d4_morioka', title: '🏨 Day 4–5 住宿｜盛岡站前里士滿酒店（12/17–12/19 連住 2 晚）', placeholder: '參考編號...', defaultCode: '5204477740', custom: false },
  { id: 'v_d6_aizu', title: '🏨 Day 6 住宿｜東橫INN 會津若松站前（12/19 入住・已付 HK$598.60）', placeholder: '訂單編號...', defaultCode: '1359049774103550', custom: false },
  { id: 'v_d7_omiya', title: '🏨 Day 7 住宿｜船舶酒店集團大宮REF酒店（12/20 入住・14:00起）', placeholder: '輸入大宮 REF 酒店參考編號...', defaultCode: '', custom: false },
  { id: 'v_yukinohana', title: '♨️ Day 8 住宿｜湯けむりの宿 雪の花（12/21 15:00 入住・現金 ¥68,200）', placeholder: '雪の花預約碼...', defaultCode: '26112989040000', custom: false },
  { id: 'v_kiyotsu', title: '🚌 Day 9 巴士｜雪國觀光舍 清津峽直通巴士（12/22 09:50 第1便・¥10,800已付）', placeholder: '預約備忘...', defaultCode: '12/22 09:50 1便（西口雪國觀光舍領票・已付 ¥10,800）', custom: false },
  { id: 'v_d9_yokohama', title: '🏨 Day 9 住宿｜橫濱櫻木町 JR East Hotel Mets Premier（12/22 入住）', placeholder: '參考編號...', defaultCode: '6911956706', custom: false },
  { id: 'v_ikebukuro', title: '🏨 Day 10–11 住宿｜DEL style 池袋東口（12/23–12/25 連住 2 晚）', placeholder: '參考編號...', defaultCode: 'k573xlq9', custom: false }
];

let vaultDB = null;
let vaultState = {};

function openVaultDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('Japan2026VaultDB', 1);
    req.onupgradeneeded = e => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('items')) {
        db.createObjectStore('items', { keyPath: 'id' });
      }
    };
    req.onsuccess = e => { vaultDB = e.target.result; resolve(vaultDB); };
    req.onerror = e => reject(e.target.error);
  });
}

function dbPutItem(record) {
  return new Promise((resolve, reject) => {
    if (!vaultDB) return resolve();
    const tx = vaultDB.transaction('items', 'readwrite');
    tx.objectStore('items').put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = e => reject(e.target.error);
  });
}

function dbDeleteItem(id) {
  return new Promise((resolve, reject) => {
    if (!vaultDB) return resolve();
    const tx = vaultDB.transaction('items', 'readwrite');
    tx.objectStore('items').delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = e => reject(e.target.error);
  });
}

function dbGetAllItems() {
  return new Promise((resolve, reject) => {
    if (!vaultDB) return resolve([]);
    const tx = vaultDB.transaction('items', 'readonly');
    const req = tx.objectStore('items').getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = e => reject(e.target.error);
  });
}

async function initVault() {
  try {
    await openVaultDB();
    const savedList = await dbGetAllItems();
    savedList.forEach(item => { vaultState[item.id] = item; });

    for (let i = 0; i < PRESET_VAULT_ITEMS.length; i++) {
      const p = PRESET_VAULT_ITEMS[i];
      const legacyVal = localStorage.getItem('jp2026_' + p.id);
      const initialCode = legacyVal !== null ? legacyVal : (p.defaultCode || '');
      if (!vaultState[p.id]) {
        vaultState[p.id] = {
          id: p.id, title: p.title, placeholder: p.placeholder,
          code: initialCode, mediaData: '', mediaType: '',
          custom: false, userEdited: legacyVal !== null, order: i
        };
        if (initialCode) await dbPutItem(vaultState[p.id]);
      } else {
        vaultState[p.id].title = p.title;
        vaultState[p.id].placeholder = p.placeholder;
        vaultState[p.id].order = i;
        if (!vaultState[p.id].userEdited && !vaultState[p.id].code && p.defaultCode) {
          vaultState[p.id].code = p.defaultCode;
          await dbPutItem(vaultState[p.id]);
        }
      }
    }
  } catch (err) {
    PRESET_VAULT_ITEMS.forEach((p, i) => {
      const legacyVal = localStorage.getItem('jp2026_' + p.id);
      vaultState[p.id] = {
        id: p.id, title: p.title, placeholder: p.placeholder,
        code: legacyVal !== null ? legacyVal : (p.defaultCode || ''),
        mediaData: '', mediaType: '', custom: false, userEdited: legacyVal !== null, order: i
      };
    });
  }
  renderVault();
}

function renderVault() {
  const container = document.getElementById('vaultList');
  if (!container) return;
  container.innerHTML = '';
  const items = Object.values(vaultState).sort((a, b) => (a.order ?? 999) - (b.order ?? 999));

  items.forEach(item => {
    const div = document.createElement('div');
    div.className = 'vault-item' + (item.mediaData ? ' has-media' : '');

    const mediaHtml = item.mediaData ? `
      <div class="vault-media-box" onclick="openScanModal('${item.id}')">
        <img class="vault-thumb" src="${item.mediaData}" alt="憑證預覽">
        <div class="vault-media-info">
          <span class="vault-media-badge">${item.mediaType === 'qr' ? '📱 已生成離線 QR Code' : '🖼️ 已儲存憑證圖片'}</span>
          <div class="vault-media-hint">🔍 點擊全螢幕白底亮屏＋防熄芒</div>
          <div class="vault-media-code mono">${escapeHtml(item.code || '（僅儲存圖片憑證）')}</div>
        </div>
      </div>
    ` : '';

    div.innerHTML = `
      <div class="vault-top">
        <span>${escapeHtml(item.title)}</span>
        ${item.custom ? `<button type="button" class="vault-del" onclick="removeCustomVaultItem('${item.id}')">🗑 刪除</button>` : ''}
      </div>
      <div class="vault-row">
        <input class="vault-input mono" value="${escapeAttr(item.code)}"
          placeholder="${escapeAttr(item.placeholder || '輸入預約編號 / 確認碼 / 網址...')}"
          oninput="onVaultCodeInput('${item.id}', this.value)">
      </div>
      <div class="vault-tools">
        <button type="button" class="v-btn" onclick="copyVaultCode('${item.id}')">📋 複製</button>
        <button type="button" class="v-btn qr" onclick="generateVaultQR('${item.id}')">📱 轉 QR</button>
        <button type="button" class="v-btn img" onclick="document.getElementById('file_${item.id}').click()">🖼️ 上傳截圖</button>
        <input type="file" id="file_${item.id}" accept="image/*" style="display:none" onchange="handleVaultImageUpload('${item.id}', event)">
        ${item.mediaData ? `<button type="button" class="v-btn clear" onclick="clearVaultMedia('${item.id}')">✕ 移除</button>` : ''}
      </div>
      ${mediaHtml}
    `;
    container.appendChild(div);
  });
}

async function onVaultCodeInput(id, val) {
  if (!vaultState[id]) return;
  vaultState[id].code = val;
  vaultState[id].userEdited = true;
  localStorage.setItem('jp2026_' + id, val);
  await dbPutItem(vaultState[id]);
}

function copyVaultCode(id) {
  haptic();
  const item = vaultState[id];
  if (item && item.code && item.code.trim()) {
    copyRawText(item.code.trim());
  } else {
    showToast('欄位仲係空嘅，請先輸入編號！');
  }
}

async function generateVaultQR(id) {
  haptic();
  const item = vaultState[id];
  if (!item || !item.code || !item.code.trim()) {
    showToast('請先喺輸入框填寫編號或網址，再按生成 QR Code！');
    return;
  }
  try {
    const qrDataUrl = QRGen.encode(item.code.trim());
    item.mediaData = qrDataUrl;
    item.mediaType = 'qr';
    await dbPutItem(item);
    renderVault();
    showToast('✅ 已離線生成 QR Code！點擊即可亮屏掃描');
  } catch (e) {
    showToast(e.message || '生成 QR Code 失敗');
  }
}

function handleVaultImageUpload(id, event) {
  const input = event.target;
  const file = input.files && input.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onerror = () => {
    input.value = '';
    showToast('❌ 無法讀取圖片檔案，請改用 PNG 或 JPG 截圖');
  };
  reader.onload = e => {
    const img = new Image();
    img.onerror = () => {
      input.value = '';
      showToast('❌ 圖片格式唔支援或檔案損毀，請轉成 JPG/PNG 再試');
    };
    img.onload = async () => {
      try {
        const maxDim = 1200;
        let w = img.width, h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) { h = Math.round((h * maxDim) / w); w = maxDim; }
          else { w = Math.round((w * maxDim) / h); h = maxDim; }
        }
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const compressed = canvas.toDataURL('image/jpeg', 0.85);

        vaultState[id].mediaData = compressed;
        vaultState[id].mediaType = 'image';
        await dbPutItem(vaultState[id]);
        renderVault();
        showToast('✅ 憑證圖片已離線儲存！');
      } catch (err) {
        showToast('❌ 儲存圖片失敗（可能空間不足）');
      } finally {
        input.value = '';
      }
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

async function clearVaultMedia(id) {
  haptic();
  if (!vaultState[id]) return;
  vaultState[id].mediaData = '';
  vaultState[id].mediaType = '';
  await dbPutItem(vaultState[id]);
  renderVault();
  showToast('已移除圖片 / QR Code');
}

function toggleAddVaultForm() {
  haptic();
  const box = document.getElementById('addVaultBox');
  if (box) box.classList.toggle('open');
}

async function createCustomVaultItem() {
  haptic();
  const titleInp = document.getElementById('newVaultTitle');
  const codeInp = document.getElementById('newVaultCode');
  const title = titleInp.value.trim();
  if (!title) {
    showToast('請輸入憑證項目標題！');
    return;
  }
  const id = 'v_custom_' + Date.now();
  const code = codeInp.value.trim();
  const newItem = {
    id, title, placeholder: '輸入編號 / 備註...',
    code, mediaData: '', mediaType: '', custom: true, userEdited: true, order: Date.now()
  };
  vaultState[id] = newItem;
  await dbPutItem(newItem);
  titleInp.value = '';
  codeInp.value = '';
  toggleAddVaultForm();
  renderVault();
  showToast('✅ 已新增自訂憑證項目！');
}

async function removeCustomVaultItem(id) {
  haptic();
  delete vaultState[id];
  await dbDeleteItem(id);
  renderVault();
  showToast('已刪除該自訂項目');
}

let currentScanCode = '';
function openScanModal(id) {
  haptic();
  const item = vaultState[id];
  if (!item || !item.mediaData) return;
  currentScanCode = item.code || '';
  document.getElementById('scanModalTitle').textContent = item.title;
  document.getElementById('scanModalImg').src = item.mediaData;
  const codeBox = document.getElementById('scanModalCode');
  if (currentScanCode.trim()) {
    codeBox.style.display = 'block';
    codeBox.textContent = currentScanCode;
  } else {
    codeBox.style.display = 'none';
  }
  const box = document.getElementById('scanModalBox');
  if (box) box.style.transform = '';
  document.getElementById('scanModal').classList.add('open');
  document.body.classList.add('modal-open');
  requestWakeLock();
}

function closeScanModal(e) {
  if (!e || e.target.id === 'scanModal') {
    document.getElementById('scanModal').classList.remove('open');
    document.body.classList.remove('modal-open');
    releaseWakeLock();
  }
}

function copyScanCode() {
  haptic();
  if (currentScanCode.trim()) copyRawText(currentScanCode.trim());
  else showToast('此項目未填寫文字編號');
}

function exportVaultBackup() {
  haptic();
  const payload = JSON.stringify({ exportedAt: new Date().toISOString(), items: vaultState }, null, 2);
  const blob = new Blob([payload], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'Japan2026_Vault_Backup.json';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  showToast('💾 已下載備份檔 Japan2026_Vault_Backup.json');
}

function importVaultBackup(event) {
  const input = event.target;
  const file = input.files && input.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onerror = () => {
    input.value = '';
    showToast('❌ 無法讀取備份檔');
  };
  reader.onload = async e => {
    try {
      const parsed = JSON.parse(e.target.result);
      if (!parsed || !parsed.items || typeof parsed.items !== 'object') throw new Error('格式不符');
      for (const [id, rec] of Object.entries(parsed.items)) {
        vaultState[id] = { ...rec, userEdited: true };
        await dbPutItem(vaultState[id]);
      }
      renderVault();
      showToast('✅ 已成功還原所有編號與 QR／圖片！');
    } catch (err) {
      showToast('❌ 備份檔格式錯誤，無法還原');
    } finally {
      input.value = '';
    }
  };
  reader.readAsText(file);
}

function escapeHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escapeAttr(str) {
  return escapeHtml(str).replace(/"/g, '&quot;');
}

// =========================================================
// 3. 日文指差卡資料庫
// =========================================================
const JP_PHRASES = [
  {
    id: 'luggage',
    short: '寄存大喼',
    days: [1, 2, 3, 4, 5, 6, 7, 10, 12],
    label: '📍 通用｜入住前／退房後寄存大件行李（大喼）',
    jp: 'すみません。チェックイン前（チェックアウト後）に、大きなスーツケースをフロントで預かっていただけますか？',
    zh: '唔好意思，請問入住前（或退房後）可唔可以將大喼寄存喺前台？'
  },
  {
    id: 'hakkoda',
    short: '八甲田巴士',
    days: [2],
    label: '📍 Day 2 朝早青森站搭「八甲田 2號」出示預約（編號：44995717）＋ JR Pass',
    jp: 'おはようございます。8時10分発の「はっこうだ2号」を予約した Hui Tungtung（予約番号：44995717）です。JR EAST PASS を持っています。',
    zh: '早晨，我預約咗 08:10 開出嘅「八甲田 2號」（Hui Tungtung，編號 44995717），我有 JR EAST PASS。'
  },
  {
    id: 'yukinohana',
    short: '雪之花入住/寄存',
    days: [8],
    label: '📍 Day 8–9「雪の花」辦理入住搶早晚用餐＋翌朝退房寄存大喼',
    jp: '明日の朝9時50分発の清津峡バスに乗るため、朝食は一番早い時間帯を希望します。また、チェックアウト後に大きなスーツケースを12時45分頃までフロントで預かっていただけますか？',
    zh: '因為聽朝要搭 09:50 去清津峽嘅巴士，早餐希望安排最早時段。另外退房後可唔可以將大喼寄存喺前台到大約 12:45？'
  },
  {
    id: 'kiyotsu',
    short: '清津峽巴士報到',
    days: [9],
    label: '📍 Day 9 越後湯澤站西口「雪國觀光舍」報到領清津峽巴士套票',
    jp: 'おはようございます。本日9時50分発の「清津峡ツアーバス」をネットで予約した者です。受付をお願いします。',
    zh: '早晨，我喺網上預約咗今日 09:50 出發嘅「清津峽 Tour Bus」，麻煩幫我辦理報到手續。'
  },
  {
    id: 'saruyu',
    short: '預約早班猿游號',
    days: [6, 7],
    label: '📍 Day 6 請會津若松酒店代打電話預約大內宿「猿游號」早班（12:15 去 / 13:55 返）',
    jp: 'すみません。明日の大内宿行きバス「猿游号（さるゆうごう）」の電話予約をお願いできますか？（広田タクシー：0242-75-2321）大人2名、行きは12時15分発（4便）、帰りは13時55分発（5便）を希望します。',
    zh: '唔好意思，可唔可以幫我打電話預約聽日去大內宿嘅巴士「猿游號」（廣田的士：0242-75-2321）？大人 2 位，去程 12:15（4便）、回程 13:55（5便）。'
  },
  {
    id: 'taxfree',
    short: '退稅分單埋單',
    days: [10, 11, 12],
    label: '📍 池袋／銀座／上野購物：分開「退稅品」同「即食／即用物品」埋單',
    jp: '免税手続きをお願いします。日本ですぐ使う（食べる）ものは、別のお会計に分けてください。',
    zh: '麻煩辦理免稅手續。喺日本即刻會用（或即刻食）嘅物品，請幫我分開另一張單結帳。'
  }
];

function renderJpCards() {
  const container = document.getElementById('jpCardContainer');
  const switcher = document.getElementById('modalSwitcher');
  if (!container || !switcher) return;
  container.innerHTML = '';
  switcher.innerHTML = '';

  JP_PHRASES.forEach((item, idx) => {
    const card = document.createElement('div');
    card.className = 'jp-card';
    card.innerHTML = `
      <div class="jp-top">
        <div class="jp-label">${escapeHtml(item.label)}</div>
        <div class="jp-actions">
          <button type="button" class="jp-btn" onclick="openModalByIdx(${idx})">🔍 全螢幕放大</button>
          <button type="button" class="jp-btn" onclick="copyJpByIdx(${idx})">📋 複製</button>
        </div>
      </div>
      <div class="jp-text">${escapeHtml(item.jp)}</div>
      <div class="jp-zh">${escapeHtml(item.zh)}</div>
    `;
    container.appendChild(card);

    const mBtn = document.createElement('button');
    mBtn.type = 'button';
    mBtn.className = 'ms-btn';
    mBtn.id = 'ms-btn-' + idx;
    mBtn.textContent = item.short;
    mBtn.onclick = () => openModalByIdx(idx);
    switcher.appendChild(mBtn);
  });
}

let currentModalIdx = 0;
function openModalByIdx(idx) {
  haptic();
  currentModalIdx = idx;
  const item = JP_PHRASES[idx];
  document.getElementById('modalLabel').textContent = item.label;
  document.getElementById('modalJpText').textContent = item.jp;
  document.getElementById('modalZhText').textContent = item.zh;
  document.querySelectorAll('.ms-btn').forEach((b, i) => b.classList.toggle('active', i === idx));
  const box = document.getElementById('jpModalBox');
  if (box) box.style.transform = '';
  document.getElementById('jpModal').classList.add('open');
  document.body.classList.add('modal-open');
  requestWakeLock();
}

function closeJpModal(e) {
  if (!e || e.target.id === 'jpModal') {
    document.getElementById('jpModal').classList.remove('open');
    document.body.classList.remove('modal-open');
    releaseWakeLock();
  }
}

function copyJpByIdx(idx) {
  haptic();
  if (JP_PHRASES[idx]) copyRawText(JP_PHRASES[idx].jp);
}

function copyModalJp() {
  copyJpByIdx(currentModalIdx);
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    closeJpModal();
    closeScanModal();
  }
});

// =========================================================
// 4. 今日 / 釘選焦點系統、出發倒數、單日預設展開與情境背景連動
// =========================================================
let focusedDay = 1;

function getSceneMetaForDay(day) {
  if ([2, 3, 8].includes(day)) return { key: 'onsen-snow', label: '♨️ 溫泉暖雪' };
  if ([4, 5, 6, 7, 9].includes(day)) return { key: 'snow', label: '❄️ 雪國飄雪' };
  return { key: 'christmas', label: '🎄 聖誕散景' };
}

function updateTripCountdown() {
  const el = document.getElementById('tripCountdown');
  if (!el) return;
  const now = new Date();
  const start = new Date('2026-12-14T00:00:00+09:00');
  const end = new Date('2026-12-25T23:59:59+09:00');
  const msDay = 1000 * 60 * 60 * 24;
  if (now < start) {
    const daysLeft = Math.ceil((start - now) / msDay);
    el.textContent = `⏳ 距離出發 ${daysLeft} 日`;
  } else if (now <= end) {
    const dayNum = Math.floor((now - start) / msDay) + 1;
    el.textContent = `✈️ 旅程 Day ${dayNum} 進行中`;
  } else {
    el.textContent = `❄️ 12日11夜冬日回憶`;
  }
}

function detectTodayTripDay() {
  const now = new Date();
  const start = new Date('2026-12-14T00:00:00+09:00');
  const diff = Math.floor((now - start) / (1000 * 60 * 60 * 24)) + 1;
  return (diff >= 1 && diff <= 12) ? diff : 1;
}

function expandOnlyDay(dayNum) {
  document.querySelectorAll('.day-card').forEach(card => {
    const d = parseInt(card.getAttribute('data-day'), 10);
    card.classList.toggle('collapsed', d !== dayNum);
  });
}

function initFocusDay() {
  const saved = localStorage.getItem('jp2026_pinned_day');
  if (saved) {
    const parsed = parseInt(saved, 10);
    focusedDay = (parsed >= 1 && parsed <= 12) ? parsed : 1;
  } else {
    focusedDay = detectTodayTripDay();
  }
  // 預設只展開焦點當日，保持清爽專注
  expandOnlyDay(focusedDay);
  updateFocusUI();
}

function pinDay(d) {
  haptic();
  focusedDay = d;
  localStorage.setItem('jp2026_pinned_day', String(d));
  updateFocusUI();
  showToast(`已將 Day ${d} 釘選為焦點日！`);
}

function resetFocusToToday() {
  haptic();
  localStorage.removeItem('jp2026_pinned_day');
  focusedDay = detectTodayTripDay();
  expandOnlyDay(focusedDay);
  updateFocusUI();
  showToast(`已恢復自動偵測（目前顯示 Day ${focusedDay}）`);
}

function stepFocusDay(delta) {
  haptic();
  let next = focusedDay + delta;
  if (next < 1) next = 12;
  if (next > 12) next = 1;
  focusedDay = next;
  expandOnlyDay(focusedDay);
  updateFocusUI();
}

function updateFocusUI() {
  const card = document.getElementById('day-' + focusedDay);
  if (!card) return;
  const isPinned = localStorage.getItem('jp2026_pinned_day') === String(focusedDay);
  document.getElementById('focusBadge').textContent = isPinned
    ? `📌 已釘選焦點｜DAY ${focusedDay}`
    : `🗓️ 焦點行程｜DAY ${focusedDay}`;
  document.getElementById('focusTitle').textContent = card.querySelector('.day-title').textContent;
  document.getElementById('focusMeta').innerHTML = card.querySelector('.day-meta').innerHTML;

  document.querySelectorAll('.day-card').forEach(c => {
    const d = parseInt(c.getAttribute('data-day'), 10);
    const pinnedHere = localStorage.getItem('jp2026_pinned_day') === String(d);
    c.classList.toggle('pinned-card', d === focusedDay);
    const pBtn = c.querySelector('.pin-btn');
    if (pBtn) {
      pBtn.classList.toggle('is-pinned', pinnedHere);
      pBtn.textContent = pinnedHere ? '✅ 已釘選焦點日' : '📌 釘選為焦點日';
    }
  });

  document.querySelectorAll('.d-chip').forEach(chip => {
    const isAct = parseInt(chip.getAttribute('data-d'), 10) === focusedDay;
    chip.classList.toggle('active', isAct);
    if (isAct) {
      chip.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  });

  // 同步情境背景與頂部標籤
  const scene = getSceneMetaForDay(focusedDay);
  const pill = document.getElementById('scenePill');
  if (pill) pill.textContent = scene.label;
  if (window.BokehBG && typeof window.BokehBG.setSceneForDay === 'function') {
    window.BokehBG.setSceneForDay(focusedDay);
  }
}

function jumpToFocusedCard() {
  haptic();
  jumpToDay('day-' + focusedDay);
}

function openSosForFocused() {
  let foundIdx = JP_PHRASES.findIndex(p => p.days.includes(focusedDay));
  if (foundIdx === -1) foundIdx = 0;
  openModalByIdx(foundIdx);
}

function switchTab(viewId, btn) {
  haptic();
  document.querySelectorAll('.app-view').forEach(v => v.classList.remove('active'));
  const view = document.getElementById(viewId);
  if (view) view.classList.add('active');
  document.querySelectorAll('.dock-btn').forEach(b => b.classList.remove('active'));
  if (btn) {
    btn.classList.add('active');
  } else {
    const targetBtn = document.querySelector(`.dock-btn[data-view="${viewId}"]`);
    if (targetBtn) targetBtn.classList.add('active');
  }
  const stripWrap = document.getElementById('dayStripWrap');
  if (stripWrap) {
    stripWrap.classList.toggle('hidden-strip', viewId !== 'view-daily');
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function switchAndJump(dayId) {
  switchTab('view-daily');
  setTimeout(() => jumpToDay(dayId), 70);
}

function jumpToDay(dayId) {
  haptic();
  const card = document.getElementById(dayId);
  if (!card) return;
  const targetDay = parseInt(card.getAttribute('data-day'), 10);
  // 若當日被篩選隱藏，自動切回全部 12 日
  if (card.classList.contains('hidden')) {
    const allBtn = document.querySelector('.pill-btn');
    filterDays('all', allBtn);
  }
  expandOnlyDay(targetDay);
  card.classList.remove('hidden', 'collapsed');
  focusedDay = targetDay;
  updateFocusUI();
  setTimeout(() => {
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, 60);
}

function toggleDay(dayId) {
  haptic();
  const card = document.getElementById(dayId);
  if (!card) return;
  const willExpand = card.classList.contains('collapsed');
  card.classList.toggle('collapsed');
  if (willExpand) {
    focusedDay = parseInt(card.getAttribute('data-day'), 10);
    updateFocusUI();
  }
}

function toggleAllDays(collapse) {
  haptic();
  document.querySelectorAll('.day-card').forEach(card => {
    if (collapse) card.classList.add('collapsed');
    else card.classList.remove('collapsed');
  });
}

function filterDays(tag, btn) {
  haptic();
  document.querySelectorAll('.pill-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  document.querySelectorAll('.day-card').forEach(card => {
    const tags = card.getAttribute('data-tags') || '';
    if (tag === 'all' || tags.includes(tag)) {
      card.classList.remove('hidden');
      if (tag !== 'all') card.classList.remove('collapsed');
    } else {
      card.classList.add('hidden');
    }
  });
  if (tag === 'all') {
    expandOnlyDay(focusedDay);
  }
}

// =========================================================
// 5. 手機手勢：焦點卡左右掃切日 + 彈窗向下掃關閉
// =========================================================
function initGestures() {
  const hero = document.getElementById('focusHero');
  if (hero) {
    let startX = 0, startY = 0;
    hero.addEventListener('touchstart', e => {
      if (!e.touches[0]) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
    }, { passive: true });

    hero.addEventListener('touchend', e => {
      if (!e.changedTouches[0]) return;
      const dx = e.changedTouches[0].clientX - startX;
      const dy = e.changedTouches[0].clientY - startY;
      if (Math.abs(dx) > 52 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        stepFocusDay(dx < 0 ? 1 : -1);
      }
    }, { passive: true });
  }

  function bindSwipeDownClose(boxId, closeFn) {
    const box = document.getElementById(boxId);
    if (!box) return;
    let startY = 0, dragging = false, deltaY = 0;

    box.addEventListener('touchstart', e => {
      if (box.scrollTop > 2 || !e.touches[0]) return;
      startY = e.touches[0].clientY;
      dragging = true;
      deltaY = 0;
      box.style.transition = 'none';
    }, { passive: true });

    box.addEventListener('touchmove', e => {
      if (!dragging || !e.touches[0]) return;
      deltaY = e.touches[0].clientY - startY;
      if (deltaY > 0) {
        box.style.transform = `translateY(${Math.min(deltaY * 0.65, 160)}px)`;
      }
    }, { passive: true });

    box.addEventListener('touchend', () => {
      if (!dragging) return;
      dragging = false;
      box.style.transition = 'transform 0.18s ease';
      if (deltaY > 85) {
        haptic();
        closeFn();
      }
      box.style.transform = '';
    }, { passive: true });
  }

  bindSwipeDownClose('jpModalBox', () => closeJpModal());
  bindSwipeDownClose('scanModalBox', () => closeScanModal());
}

// =========================================================
// 6. 省電／雪地高對比模式開關（連動暫停 bokeh-bg 動畫）
// =========================================================
function applyEcoMode(enabled) {
  document.body.classList.toggle('eco-mode', enabled);
  const btn = document.getElementById('ecoToggleBtn');
  if (btn) {
    btn.classList.toggle('eco-active', enabled);
    btn.textContent = enabled ? '⚡ 省電：開' : '⚡ 省電';
  }
  if (window.BokehBG && typeof window.BokehBG.setPaused === 'function') {
    window.BokehBG.setPaused(enabled);
  }
}

function initEcoMode() {
  const saved = localStorage.getItem('jp2026_eco_mode');
  const preferReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const enabled = saved !== null ? saved === '1' : preferReduced;
  applyEcoMode(enabled);
}

function toggleEcoMode() {
  haptic();
  const next = !document.body.classList.contains('eco-mode');
  localStorage.setItem('jp2026_eco_mode', next ? '1' : '0');
  applyEcoMode(next);
  showToast(next ? '⚡ 已開啟省電／雪地高對比模式' : '❄️ 已恢復情境冬日動態背景');
}

// =========================================================
// 7. 出發前勾選清單、剪貼簿後備複製與 Toast 提示
// =========================================================
document.querySelectorAll('#checklist input[type="checkbox"]').forEach(chk => {
  const key = 'jp2026_' + chk.dataset.key;
  const saved = localStorage.getItem(key);
  if (saved === '1') {
    chk.checked = true;
    chk.closest('.chk-item').classList.add('done');
  } else if (saved === '0') {
    chk.checked = false;
    chk.closest('.chk-item').classList.remove('done');
  } else if (chk.checked) {
    chk.closest('.chk-item').classList.add('done');
  }
  chk.addEventListener('change', () => {
    haptic();
    localStorage.setItem(key, chk.checked ? '1' : '0');
    chk.closest('.chk-item').classList.toggle('done', chk.checked);
  });
});

function fallbackCopyText(txt) {
  try {
    const ta = document.createElement('textarea');
    ta.value = txt;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    showToast(ok ? '已複製到剪貼簿！' : '複製失敗，請長按手動複製');
  } catch (e) {
    showToast('複製失敗，請長按手動複製');
  }
}

function copyRawText(txt) {
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(txt)
      .then(() => showToast('已複製到剪貼簿！'))
      .catch(() => fallbackCopyText(txt));
  } else {
    fallbackCopyText(txt);
  }
}

let toastTimer = null;
function showToast(msg) {
  const t = document.getElementById('toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

// =========================================================
// 8. 註冊 PWA Service Worker（實現真正斷網離線存取）
// =========================================================
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

updateTripCountdown();
initEcoMode();
initVault();
renderJpCards();
initFocusDay();
initGestures();
