(() => {
  const FRAME_PNG = 0x01;
  const FRAME_H264 = 0x02;

  const canvas = document.getElementById('screenCanvas');
  const ctx = canvas.getContext('2d');
  const statusBadge = document.getElementById('statusBadge');
  const offlineOverlay = document.getElementById('offlineOverlay');
  const offlineMsg = document.getElementById('offlineMsg');
  const modeToggleBtn = document.getElementById('modeToggleBtn');
  const rotateBtn = document.getElementById('rotateBtn');
  const fullscreenBtn = document.getElementById('fullscreenBtn');
  const fsFloatBar = document.getElementById('fsFloatBar');
  const exitFullscreenBtn = document.getElementById('exitFullscreenBtn');
  const fsRotateBtn = document.getElementById('fsRotateBtn');
  const reconnectBtn = document.getElementById('reconnectBtn');
  const touchRipple = document.getElementById('touchRipple');
  const adbTargetInput = document.getElementById('adbTargetInput');
  const connectTargetBtn = document.getElementById('connectTargetBtn');

  const appsGrid = document.getElementById('appsGrid');
  const refreshAppsBtn = document.getElementById('refreshAppsBtn');

  const dropZone = document.getElementById('dropZone');
  const apkFileInput = document.getElementById('apkFileInput');
  const apkUrlInput = document.getElementById('apkUrlInput');
  const installUrlBtn = document.getElementById('installUrlBtn');
  const uploadCard = document.getElementById('uploadCard');
  const uploadFileName = document.getElementById('uploadFileName');
  const uploadPercent = document.getElementById('uploadPercent');
  const progressBar = document.getElementById('progressBar');
  const uploadStatus = document.getElementById('uploadStatus');
  const installResult = document.getElementById('installResult');

  const keyboardModal = document.getElementById('keyboardModal');
  const openKeyboardBtn = document.getElementById('openKeyboardBtn');
  const textSendInput = document.getElementById('textSendInput');
  const sendTextBtn = document.getElementById('sendTextBtn');
  const sendDelBtn = document.getElementById('sendDelBtn');
  const sendEnterBtn = document.getElementById('sendEnterBtn');
  const cancelKeyboardBtn = document.getElementById('cancelKeyboardBtn');
  const toastEl = document.getElementById('toast');

  let ws = null;
  let screenSize = { width: 720, height: 1280 };
  let activeMode = 'auto';
  let preferredMode = typeof VideoDecoder === 'function' ? 'auto' : 'png';
  let fpsCount = 0;
  let lastFpsTick = performance.now();

  // WebCodecs H.264 decoder state
  let videoDecoder = null;
  let spsNal = null;
  let ppsNal = null;
  let decoderConfigured = false;
  let hasDecodedKeyFrame = false;
  let frameTimestamp = 0;
  let pendingPngRender = false;

  // Toast helper
  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2800);
  }

  function setStatus(state, text) {
    statusBadge.className = `badge badge-${state}`;
    statusBadge.textContent = text;
  }

  // Tab navigation
  function switchTab(tabName) {
    document.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tabName);
    });
    document.querySelectorAll('.view').forEach((v) => {
      v.classList.toggle('active', v.id === `view-${tabName}`);
    });
    if (tabName === 'apps') {
      loadApps();
    }
  }

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // WebSocket Stream Connection
  function connectWs() {
    if (ws) {
      try {
        ws.close();
      } catch (_) {}
      ws = null;
    }

    resetDecoder();
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${location.host}/ws?mode=${encodeURIComponent(preferredMode)}`;
    setStatus('wait', 'Connecting...');

    ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';

    ws.onopen = () => {
      setStatus('wait', 'Waiting for Android...');
    };

    ws.onmessage = (event) => {
      if (typeof event.data === 'string') {
        handleControlMessage(JSON.parse(event.data));
      } else {
        handleBinaryFrame(new Uint8Array(event.data));
      }
    };

    ws.onclose = () => {
      setStatus('err', 'Disconnected — Retrying...');
      setTimeout(() => {
        if (!ws || ws.readyState === WebSocket.CLOSED) {
          connectWs();
        }
      }, 2500);
    };

    ws.onerror = () => {
      setStatus('err', 'Connection Error');
    };
  }

  function handleControlMessage(msg) {
    if (msg.type === 'meta') {
      if (msg.screenSize) {
        screenSize = msg.screenSize;
      }
      if (msg.mode) {
        activeMode = msg.mode;
        modeToggleBtn.textContent = msg.mode.toUpperCase();
      }
      if (msg.connected) {
        offlineOverlay.classList.add('hidden');
        setStatus('ok', `Live (${activeMode.toUpperCase()})`);
      } else {
        offlineOverlay.classList.remove('hidden');
        setStatus('wait', 'Waiting for Android');
      }
    } else if (msg.type === 'status') {
      if (!msg.connected) {
        offlineOverlay.classList.remove('hidden');
        if (msg.message) offlineMsg.textContent = msg.message;
        setStatus('wait', 'Android Offline');
      }
    } else if (msg.type === 'notice' && msg.message) {
      showToast(msg.message);
    }
  }

  function handleBinaryFrame(bytes) {
    if (!bytes || bytes.length < 2) return;
    const frameType = bytes[0];
    const payload = bytes.subarray(1);

    offlineOverlay.classList.add('hidden');

    if (frameType === FRAME_PNG) {
      renderPngFrame(payload);
    } else if (frameType === FRAME_H264) {
      decodeH264Nal(payload);
    }
  }

  function bumpFps(label) {
    fpsCount++;
    const now = performance.now();
    if (now - lastFpsTick >= 1000) {
      const fps = Math.round((fpsCount * 1000) / (now - lastFpsTick));
      setStatus('ok', `Live · ${fps} FPS (${label})`);
      fpsCount = 0;
      lastFpsTick = now;
    }
  }

  // Universal PNG frame renderer
  async function renderPngFrame(pngBytes) {
    if (pendingPngRender) return;
    pendingPngRender = true;
    try {
      const blob = new Blob([pngBytes], { type: 'image/png' });
      const bitmap = await createImageBitmap(blob);
      if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
      }
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      bumpFps('COMPAT');
    } catch (_) {
    } finally {
      pendingPngRender = false;
    }
  }

  // Fast WebCodecs H.264 NAL renderer
  function resetDecoder() {
    if (videoDecoder) {
      try {
        videoDecoder.close();
      } catch (_) {}
      videoDecoder = null;
    }
    spsNal = null;
    ppsNal = null;
    decoderConfigured = false;
    hasDecodedKeyFrame = false;
    frameTimestamp = 0;
  }

  function getNalType(nal) {
    if (nal.length < 5) return -1;
    const off = nal[2] === 1 ? 3 : 4;
    return nal[off] & 0x1f;
  }

  function getAvcCodecString(sps) {
    const off = sps[2] === 1 ? 3 : 4;
    if (sps.length < off + 4) return 'avc1.42E01F';
    const profile = sps[off + 1].toString(16).padStart(2, '0');
    const compat = sps[off + 2].toString(16).padStart(2, '0');
    const level = sps[off + 3].toString(16).padStart(2, '0');
    return `avc1.${profile}${compat}${level}`;
  }

  function decodeH264Nal(nal) {
    if (typeof VideoDecoder !== 'function') {
      preferredMode = 'png';
      sendWs({ type: 'mode', mode: 'png' });
      return;
    }

    const nalType = getNalType(nal);
    if (nalType === 7) {
      spsNal = nal;
      return;
    }
    if (nalType === 8) {
      ppsNal = nal;
      return;
    }
    // Only feed actual video slices (IDR=5, non-IDR=1) to WebCodecs
    if (nalType !== 5 && nalType !== 1) {
      return;
    }

    if (!decoderConfigured && spsNal && ppsNal) {
      try {
        videoDecoder = new VideoDecoder({
          output: (frame) => {
            if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
              canvas.width = frame.displayWidth;
              canvas.height = frame.displayHeight;
            }
            ctx.drawImage(frame, 0, 0);
            frame.close();
            bumpFps('HD');
          },
          error: () => {
            resetDecoder();
          },
        });
        videoDecoder.configure({
          codec: getAvcCodecString(spsNal),
          optimizeForLatency: true,
        });
        decoderConfigured = true;
      } catch (_) {
        preferredMode = 'png';
        sendWs({ type: 'mode', mode: 'png' });
        return;
      }
    }

    if (!decoderConfigured || !videoDecoder || videoDecoder.state !== 'configured') return;

    const isKey = nalType === 5;
    // WebCodecs strictly requires the very first decoded chunk after configure() to be a keyframe
    if (!hasDecodedKeyFrame && !isKey) {
      return;
    }

    let chunkBytes = nal;
    if (isKey && spsNal && ppsNal) {
      chunkBytes = new Uint8Array(spsNal.length + ppsNal.length + nal.length);
      chunkBytes.set(spsNal, 0);
      chunkBytes.set(ppsNal, spsNal.length);
      chunkBytes.set(nal, spsNal.length + ppsNal.length);
    }

    try {
      frameTimestamp += 33333;
      videoDecoder.decode(
        new EncodedVideoChunk({
          type: isKey ? 'key' : 'delta',
          timestamp: frameTimestamp,
          data: chunkBytes,
        })
      );
      if (isKey) hasDecodedKeyFrame = true;
    } catch (_) {}
  }

  function sendWs(obj) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
    }
  }

  // Accurate Touch & Pointer mapping onto Android coordinates
  let pointerStart = null;

  function toAndroidCoords(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const normX = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const normY = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    return {
      x: Math.round(normX * screenSize.width),
      y: Math.round(normY * screenSize.height),
      localX: clientX - rect.left + canvas.offsetLeft,
      localY: clientY - rect.top + canvas.offsetTop,
    };
  }

  function showRipple(localX, localY) {
    touchRipple.style.left = `${localX}px`;
    touchRipple.style.top = `${localY}px`;
    touchRipple.classList.add('show');
    setTimeout(() => touchRipple.classList.remove('show'), 220);
  }

  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const pt = toAndroidCoords(e.clientX, e.clientY);
    if (!pt) return;
    pointerStart = { ...pt, time: performance.now() };
    showRipple(pt.localX, pt.localY);
  });

  canvas.addEventListener('pointerup', (e) => {
    if (!pointerStart) return;
    const end = toAndroidCoords(e.clientX, e.clientY);
    const start = pointerStart;
    pointerStart = null;
    if (!end) return;

    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const dist = Math.hypot(dx, dy);
    const elapsed = Math.max(60, Math.round(performance.now() - start.time));

    if (dist < 18 && elapsed < 500) {
      sendWs({ type: 'tap', x: end.x, y: end.y });
    } else {
      sendWs({
        type: 'swipe',
        x1: start.x,
        y1: start.y,
        x2: end.x,
        y2: end.y,
        duration: Math.min(1200, Math.max(120, elapsed)),
      });
    }
  });

  canvas.addEventListener('pointercancel', () => {
    pointerStart = null;
  });

  // Hardware button controls (both bottom bar and fullscreen floating bar)
  document.querySelectorAll('[data-key]').forEach((btn) => {
    btn.addEventListener('click', () => {
      sendWs({ type: 'key', keyCode: btn.dataset.key });
    });
  });

  // 1-Tap Immersive Fullscreen Mode
  function setFullscreen(enabled) {
    document.body.classList.toggle('is-fullscreen', enabled);
    if (fsFloatBar) fsFloatBar.classList.toggle('hidden', !enabled);
    if (enabled) {
      switchTab('screen');
      if (document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {});
      }
    } else if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  }

  if (fullscreenBtn) fullscreenBtn.addEventListener('click', () => setFullscreen(true));
  if (exitFullscreenBtn) exitFullscreenBtn.addEventListener('click', () => setFullscreen(false));
  if (fsRotateBtn && rotateBtn) fsRotateBtn.addEventListener('click', () => rotateBtn.click());

  // Portrait / Landscape toggle for iPhone screen fit
  let currentOrient = 'landscape';
  if (rotateBtn) {
    rotateBtn.addEventListener('click', async () => {
      const next = currentOrient === 'portrait' ? 'landscape' : 'portrait';
      showToast(`Switching to ${next}...`);
      try {
        const res = await fetch('/api/orientation', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: next }),
        });
        const data = await res.json();
        if (data.ok) {
          currentOrient = next;
          rotateBtn.textContent = next === 'portrait' ? '📺 Landscape' : '📱 Portrait';
          resetDecoder();
          showToast(`Switched to ${next} (${data.screenSize.width}x${data.screenSize.height})`);
        } else {
          showToast(data.error || 'Could not switch orientation');
        }
      } catch (_) {
        showToast('Orientation request failed');
      }
    });
  }

  // Mode Toggle (AUTO/H264 <-> PNG Compat)
  modeToggleBtn.addEventListener('click', () => {
    const next = activeMode === 'png' ? 'h264' : 'png';
    preferredMode = next;
    activeMode = next;
    modeToggleBtn.textContent = next.toUpperCase();
    resetDecoder();
    sendWs({ type: 'mode', mode: next });
    showToast(`Switched stream mode to ${next.toUpperCase()}`);
  });

  // Reconnect & Manual ADB Target
  async function reconnectAndroid(target) {
    setStatus('wait', 'Connecting...');
    try {
      const res = await fetch('/api/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(target ? { target } : {}),
      });
      const data = await res.json();
      if (data.connected) {
        showToast(`Connected to ${data.serial}`);
        connectWs();
      } else {
        showToast('Android not found — enable ADB in BlueStacks/Redroid');
        setStatus('wait', 'Android Offline');
      }
    } catch (_) {
      showToast('Server unreachable');
    }
  }

  reconnectBtn.addEventListener('click', () => reconnectAndroid());
  connectTargetBtn.addEventListener('click', () => reconnectAndroid(adbTargetInput.value.trim()));

  // Keyboard modal
  openKeyboardBtn.addEventListener('click', () => {
    keyboardModal.classList.remove('hidden');
    textSendInput.focus();
  });
  cancelKeyboardBtn.addEventListener('click', () => keyboardModal.classList.add('hidden'));
  sendTextBtn.addEventListener('click', () => {
    const val = textSendInput.value;
    if (val) {
      sendWs({ type: 'text', text: val });
      textSendInput.value = '';
      showToast('Text sent');
    }
    keyboardModal.classList.add('hidden');
  });
  sendDelBtn.addEventListener('click', () => sendWs({ type: 'key', keyCode: 'KEYCODE_DEL' }));
  sendEnterBtn.addEventListener('click', () => sendWs({ type: 'key', keyCode: 'KEYCODE_ENTER' }));

  // Apps Drawer
  const COLORS = ['#3b82f6', '#8b5cf6', '#06b6d4', '#10b981', '#f59e0b', '#ec4899', '#6366f1'];

  async function loadApps() {
    appsGrid.innerHTML = '<div class="empty-state">Loading installed Android apps...</div>';
    try {
      const res = await fetch('/api/apps');
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'Failed to load apps');

      if (!data.apps.length) {
        appsGrid.innerHTML =
          '<div class="empty-state">কোনো থার্ড-পার্টি APK এখনো ইনস্টল করা নেই। নিচে "Install APK" ট্যাবে গিয়ে আপনার প্রথম .apk ইনস্টল করুন!</div>';
        return;
      }

      appsGrid.innerHTML = '';
      data.apps.forEach((app, idx) => {
        const card = document.createElement('div');
        card.className = 'app-card';
        const color = COLORS[idx % COLORS.length];
        const initials = app.name.slice(0, 2).toUpperCase();

        card.innerHTML = `
          <div class="app-avatar" style="background:${color}">${initials}</div>
          <div>
            <div class="app-name" title="${app.name}">${app.name}</div>
            <div class="app-pkg" title="${app.packageName}">${app.packageName}</div>
          </div>
          <div class="app-actions">
            <button class="primary-btn launch-btn">Open</button>
            <button class="danger-btn uninstall-btn">Remove</button>
          </div>
        `;

        card.querySelector('.launch-btn').addEventListener('click', async () => {
          showToast(`Opening ${app.name}...`);
          await fetch('/api/launch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ packageName: app.packageName }),
          });
          switchTab('screen');
        });

        card.querySelector('.uninstall-btn').addEventListener('click', async () => {
          if (!confirm(`Uninstall ${app.name}?`)) return;
          const r = await fetch('/api/uninstall', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ packageName: app.packageName }),
          });
          const d = await r.json();
          if (d.ok) {
            showToast(`${app.name} uninstalled`);
            loadApps();
          } else {
            showToast(d.error || 'Uninstall failed');
          }
        });

        appsGrid.appendChild(card);
      });
    } catch (err) {
      appsGrid.innerHTML = `<div class="empty-state">${err.message}</div>`;
    }
  }

  refreshAppsBtn.addEventListener('click', loadApps);

  // APK Upload & Install (label natively triggers apkFileInput on iOS Safari & WKWebView)
  apkFileInput.addEventListener('change', () => {
    if (apkFileInput.files && apkFileInput.files[0]) {
      uploadApk(apkFileInput.files[0]);
      apkFileInput.value = '';
    }
  });

  if (installUrlBtn && apkUrlInput) {
    installUrlBtn.addEventListener('click', async () => {
      const url = apkUrlInput.value.trim();
      if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
        showToast('Please paste a valid http/https APK URL');
        return;
      }
      uploadCard.classList.remove('hidden');
      installResult.classList.add('hidden');
      uploadFileName.textContent = url.split('/').pop() || 'remote.apk';
      uploadPercent.textContent = '...';
      progressBar.style.width = '60%';
      uploadStatus.textContent = 'Downloading & installing on Android engine...';
      try {
        const res = await fetch('/api/install-url', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url }),
        });
        const data = await res.json();
        if (res.ok && data.ok) {
          progressBar.style.width = '100%';
          uploadPercent.textContent = '100%';
          uploadStatus.textContent = 'Installed successfully!';
          installResult.className = 'result-banner success';
          installResult.innerHTML = `<strong>✅ ${data.fileName} ইনস্টল সম্পন্ন!</strong><br/>এখন "My Apps" বা "Live Screen"-এ গিয়ে অ্যাপটি চালাতে পারবেন।`;
          installResult.classList.remove('hidden');
          apkUrlInput.value = '';
          showToast(`${data.fileName} installed!`);
        } else {
          throw new Error(data.error || 'Install from URL failed');
        }
      } catch (err) {
        progressBar.style.width = '0%';
        uploadStatus.textContent = 'Installation failed';
        installResult.className = 'result-banner error';
        installResult.textContent = `❌ Error: ${err.message}`;
        installResult.classList.remove('hidden');
      }
    });
  }

  ['dragenter', 'dragover'].forEach((ev) => {
    dropZone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropZone.classList.add('dragover');
    });
  });

  ['dragleave', 'drop'].forEach((ev) => {
    dropZone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropZone.classList.remove('dragover');
    });
  });

  dropZone.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) uploadApk(file);
  });

  function uploadApk(file) {
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.apk') && !lower.endsWith('.xapk') && !lower.endsWith('.apks')) {
      showToast('Please select a .apk, .xapk, or .apks file');
      return;
    }

    uploadCard.classList.remove('hidden');
    installResult.classList.add('hidden');
    uploadFileName.textContent = file.name;
    uploadPercent.textContent = '0%';
    progressBar.style.width = '0%';
    uploadStatus.textContent = 'Uploading APK to Android engine...';

    const formData = new FormData();
    formData.append('apk', file);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/install-apk');

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        const pct = Math.round((e.loaded / e.total) * 100);
        uploadPercent.textContent = `${pct}%`;
        progressBar.style.width = `${pct}%`;
        if (pct === 100) {
          uploadStatus.textContent = 'Installing inside virtual Android (adb install)...';
        }
      }
    };

    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch (_) {}

      if (xhr.status >= 200 && xhr.status < 300 && data.ok) {
        uploadStatus.textContent = 'Installed successfully!';
        installResult.className = 'result-banner success';
        installResult.innerHTML = `
          <strong>✅ ${data.fileName} ইনস্টল সম্পন্ন!</strong><br/>
          এখন "My Apps" অথবা "Live Screen"-এ গিয়ে অ্যাপটি চালাতে পারবেন।
        `;
        installResult.classList.remove('hidden');
        showToast(`${data.fileName} installed!`);
      } else {
        uploadStatus.textContent = 'Installation failed';
        installResult.className = 'result-banner error';
        installResult.textContent = `❌ Error: ${data.error || 'Failed to install APK'}`;
        installResult.classList.remove('hidden');
      }
    };

    xhr.onerror = () => {
      uploadStatus.textContent = 'Upload failed (network error)';
      installResult.className = 'result-banner error';
      installResult.textContent = '❌ Network error while uploading APK.';
      installResult.classList.remove('hidden');
    };

    xhr.send(formData);
  }

  // Boot
  connectWs();
})();
