(() => {
  const FRAME_PNG = 0x01;
  const FRAME_SCRCPY_H264 = 0x03;
  const FRAME_AUDIO_PCM = 0x04;

  // Shim ManagedMediaSource on iOS 17.1+ Safari so JMuxer plays 60FPS H.264 even over plain HTTP LAN
  if (typeof window.MediaSource === 'undefined' && typeof window.ManagedMediaSource !== 'undefined') {
    window.MediaSource = window.ManagedMediaSource;
  }

  const canvas = document.getElementById('screenCanvas');
  const videoEl = document.getElementById('screenVideo');
  const ctx = canvas.getContext('2d');
  const statusBadge = document.getElementById('statusBadge');
  const offlineOverlay = document.getElementById('offlineOverlay');
  const offlineMsg = document.getElementById('offlineMsg');
  const modeToggleBtn = document.getElementById('modeToggleBtn');
  const rotateBtn = document.getElementById('rotateBtn');
  const soundBtn = document.getElementById('soundBtn');
  const fullscreenBtn = document.getElementById('fullscreenBtn');
  const fsFloatWrap = document.getElementById('fsFloatWrap');
  const fsOrbBtn = document.getElementById('fsOrbBtn');
  const fsMenu = document.getElementById('fsMenu');
  const exitFullscreenBtn = document.getElementById('exitFullscreenBtn');
  const fsSoundBtn = document.getElementById('fsSoundBtn');
  const fsRotateBtn = document.getElementById('fsRotateBtn');
  const fsKeyboardBtn = document.getElementById('fsKeyboardBtn');
  const fsAppsBtn = document.getElementById('fsAppsBtn');
  const fsInstallBtn = document.getElementById('fsInstallBtn');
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
  let instantTouchEnabled = false;
  const hasWebCodecs = typeof VideoDecoder === 'function';
  const hasJMuxer = typeof JMuxer === 'function' && typeof window.MediaSource !== 'undefined';
  let preferredMode = hasWebCodecs || hasJMuxer ? 'auto' : 'png';
  let fpsCount = 0;
  let lastFpsTick = performance.now();

  // WebCodecs / JMuxer H.264 decoder state
  let videoDecoder = null;
  let jmuxer = null;
  let useJMuxer = !hasWebCodecs && hasJMuxer;
  let configPacket = null;
  let decoderConfigured = false;
  let hasDecodedKeyFrame = false;
  let frameTimestamp = 0;
  let pendingPngRender = false;

  // Smooth Continuous Ring-Buffer Audio Player (AudioWorklet with seamless jitter cushion!)
  let soundEnabled = true;
  let audioCtx = null;
  let audioWorkletNode = null;
  let workletReady = false;
  let audioSampleRate = 44100;
  let audioChannels = 1;
  let nextAudioTime = 0;

  function updateSoundIcons() {
    const icon = soundEnabled ? '🔊' : '🔇';
    if (soundBtn) soundBtn.textContent = icon;
    if (fsSoundBtn) fsSoundBtn.textContent = icon;
  }

  async function initAudioWorklet(ctx) {
    if (!ctx.audioWorklet || workletReady) return;
    const workletCode = `
      class PcmRingPlayer extends AudioWorkletProcessor {
        constructor() {
          super();
          this.cap = 48000 * 2; // 2s ring buffer
          this.ring = new Float32Array(this.cap);
          this.r = 0;
          this.w = 0;
          this.avail = 0;
          this.playing = false;
          this.prefill = 5292; // ~120ms cushion eliminates cuts/stutters
          this.maxBuf = 19000; // ~430ms cap keeps latency low
          this.port.onmessage = (e) => {
            const samples = e.data;
            for (let i = 0; i < samples.length; i++) {
              if (this.avail >= this.cap) {
                this.r = (this.r + 1) % this.cap;
                this.avail--;
              }
              this.ring[this.w] = samples[i];
              this.w = (this.w + 1) % this.cap;
              this.avail++;
            }
            if (this.avail > this.maxBuf) {
              const drop = this.avail - this.prefill;
              this.r = (this.r + drop) % this.cap;
              this.avail -= drop;
            }
          };
        }
        process(_inputs, outputs) {
          const out = outputs[0];
          if (!out || !out.length) return true;
          const ch0 = out[0];
          const ch1 = out.length > 1 ? out[1] : null;
          if (!this.playing) {
            if (this.avail >= this.prefill) this.playing = true;
            else {
              ch0.fill(0);
              if (ch1) ch1.fill(0);
              return true;
            }
          }
          for (let i = 0; i < ch0.length; i++) {
            if (this.avail > 0) {
              const s = this.ring[this.r];
              this.r = (this.r + 1) % this.cap;
              this.avail--;
              ch0[i] = s;
              if (ch1) ch1[i] = s;
            } else {
              ch0[i] = 0;
              if (ch1) ch1[i] = 0;
              this.playing = false;
            }
          }
          return true;
        }
      }
      registerProcessor('pcm-ring-player', PcmRingPlayer);
    `;
    try {
      const blob = new Blob([workletCode], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      audioWorkletNode = new AudioWorkletNode(ctx, 'pcm-ring-player', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      audioWorkletNode.connect(ctx.destination);
      workletReady = true;
    } catch (_) {
      workletReady = false;
    }
  }

  function unlockAudio() {
    if (!soundEnabled) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) {
      audioCtx = new AC({ sampleRate: audioSampleRate, latencyHint: 'playback' });
      nextAudioTime = 0;
      initAudioWorklet(audioCtx);
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
  }

  function playPcmAudio(pcmBytes) {
    if (!soundEnabled || !audioCtx || audioCtx.state !== 'running') return;
    const ch = audioChannels >= 2 ? 2 : 1;
    const totalSamples = Math.floor(pcmBytes.byteLength / 2);
    const frameCount = Math.floor(totalSamples / ch);
    if (frameCount <= 0) return;

    const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength);

    // Preferred: Continuous zero-gap AudioWorklet ring buffer!
    if (workletReady && audioWorkletNode) {
      const mono = new Float32Array(frameCount);
      for (let i = 0; i < frameCount; i++) {
        mono[i] = view.getInt16(i * ch * 2, true) / 32768.0;
      }
      audioWorkletNode.port.postMessage(mono, [mono.buffer]);
      return;
    }

    // Fallback: Smoothly buffered AudioBufferSourceNode (150ms..450ms window)
    const audioBuf = audioCtx.createBuffer(ch, frameCount, audioSampleRate);
    for (let c = 0; c < ch; c++) {
      const channelData = audioBuf.getChannelData(c);
      for (let i = 0; i < frameCount; i++) {
        channelData[i] = view.getInt16((i * ch + c) * 2, true) / 32768.0;
      }
    }
    const src = audioCtx.createBufferSource();
    src.buffer = audioBuf;
    src.connect(audioCtx.destination);
    const now = audioCtx.currentTime;
    if (nextAudioTime < now + 0.02 || nextAudioTime > now + 0.45) {
      nextAudioTime = now + 0.14;
    }
    src.start(nextAudioTime);
    nextAudioTime += audioBuf.duration;
  }

  function setSoundEnabled(enabled) {
    soundEnabled = enabled;
    updateSoundIcons();
    if (enabled) {
      unlockAudio();
      sendWs({ type: 'audio', enabled: true });
      showToast('🔊 Sound ON (playing on this device)');
    } else {
      sendWs({ type: 'audio', enabled: false });
      nextAudioTime = 0;
      showToast('🔇 Sound Muted');
    }
  }

  if (soundBtn) soundBtn.addEventListener('click', () => setSoundEnabled(!soundEnabled));
  if (fsSoundBtn) {
    fsSoundBtn.addEventListener('click', () => {
      setSoundEnabled(!soundEnabled);
      setFsMenuOpen(false);
    });
  }
  // Unlock iOS Safari AudioContext automatically on the very first touch anywhere!
  document.addEventListener('pointerdown', unlockAudio, { passive: true });
  document.addEventListener('touchstart', unlockAudio, { passive: true });
  updateSoundIcons();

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
      if (soundEnabled) {
        sendWs({ type: 'audio', enabled: true });
      }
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
      if (typeof msg.instantTouch === 'boolean') {
        instantTouchEnabled = msg.instantTouch;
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
    } else if (msg.type === 'audioMeta') {
      if (msg.sampleRate) audioSampleRate = msg.sampleRate;
      if (msg.channels) audioChannels = msg.channels;
    } else if (msg.type === 'notice' && msg.message) {
      showToast(msg.message);
    }
  }

  function handleBinaryFrame(bytes) {
    if (!bytes || bytes.length < 2) return;
    const frameType = bytes[0];
    if (frameType === FRAME_AUDIO_PCM) {
      playPcmAudio(bytes.subarray(1));
      return;
    }
    offlineOverlay.classList.add('hidden');

    if (frameType === FRAME_PNG) {
      renderPngFrame(bytes.subarray(1));
    } else if (frameType === FRAME_SCRCPY_H264 && bytes.length > 2) {
      const flag = bytes[1]; // 1 = config (SPS+PPS), 2 = keyframe, 0 = delta
      decodeScrcpyH264(flag, bytes.subarray(2));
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
      canvas.classList.remove('hidden');
      videoEl.classList.add('hidden');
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

  // Fast WebCodecs + JMuxer scrcpy H.264 decoder
  function resetDecoder() {
    if (videoDecoder) {
      try {
        videoDecoder.close();
      } catch (_) {}
      videoDecoder = null;
    }
    if (jmuxer) {
      try {
        jmuxer.destroy();
      } catch (_) {}
      jmuxer = null;
    }
    configPacket = null;
    decoderConfigured = false;
    hasDecodedKeyFrame = false;
    frameTimestamp = 0;
  }

  function ensureJMuxer() {
    if (jmuxer) return true;
    if (!hasJMuxer) return false;
    canvas.classList.add('hidden');
    videoEl.classList.remove('hidden');
    jmuxer = new JMuxer({
      node: 'screenVideo',
      mode: 'video',
      flushingTime: 10,
      fps: 60,
      clearBuffer: true,
      debug: false,
      onError: () => {
        resetDecoder();
      },
    });
    videoEl.play().catch(() => {});
    return true;
  }

  function extractAvcCodec(cfg) {
    for (let i = 0; i < cfg.length - 7; i++) {
      if (cfg[i] === 0 && cfg[i + 1] === 0) {
        let off = -1;
        if (cfg[i + 2] === 1) off = i + 3;
        else if (cfg[i + 2] === 0 && cfg[i + 3] === 1) off = i + 4;
        if (off !== -1 && (cfg[off] & 0x1f) === 7 && off + 3 < cfg.length) {
          const p = cfg[off + 1].toString(16).padStart(2, '0');
          const c = cfg[off + 2].toString(16).padStart(2, '0');
          const l = cfg[off + 3].toString(16).padStart(2, '0');
          return `avc1.${p}${c}${l}`;
        }
      }
    }
    return 'avc1.42E01F';
  }

  function decodeScrcpyH264(flag, payload) {
    const isConfig = flag === 0x01;
    const isKey = flag === 0x02;

    if (isConfig) {
      configPacket = new Uint8Array(payload);
      if (useJMuxer && ensureJMuxer()) {
        jmuxer.feed({ video: configPacket });
      }
      return;
    }

    // Tier 2: Hardware <video> via JMuxer (HTTP LAN / browsers without WebCodecs)
    if (useJMuxer) {
      if (!ensureJMuxer()) {
        preferredMode = 'png';
        sendWs({ type: 'mode', mode: 'png' });
        return;
      }
      if (!hasDecodedKeyFrame && !isKey) return;
      if (isKey) {
        hasDecodedKeyFrame = true;
        if (configPacket) {
          const combined = new Uint8Array(configPacket.length + payload.length);
          combined.set(configPacket, 0);
          combined.set(payload, configPacket.length);
          jmuxer.feed({ video: combined, duration: 16 });
        } else {
          jmuxer.feed({ video: payload, duration: 16 });
        }
      } else {
        jmuxer.feed({ video: payload, duration: 16 });
      }
      if (videoEl.paused) videoEl.play().catch(() => {});
      if (videoEl.buffered && videoEl.buffered.length) {
        const end = videoEl.buffered.end(videoEl.buffered.length - 1);
        if (end - videoEl.currentTime > 0.25) {
          videoEl.currentTime = Math.max(0, end - 0.03);
        }
      }
      bumpFps('60FPS');
      return;
    }

    // Tier 1: Ultra-low-latency WebCodecs hardware decoder (<60ms)
    if (!hasWebCodecs) {
      preferredMode = 'png';
      sendWs({ type: 'mode', mode: 'png' });
      return;
    }

    canvas.classList.remove('hidden');
    videoEl.classList.add('hidden');

    if (!decoderConfigured && configPacket) {
      try {
        videoDecoder = new VideoDecoder({
          output: (frame) => {
            if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
              canvas.width = frame.displayWidth;
              canvas.height = frame.displayHeight;
              screenSize = { width: frame.displayWidth, height: frame.displayHeight };
              sendWs({ type: 'videoDim', width: frame.displayWidth, height: frame.displayHeight });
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
          codec: extractAvcCodec(configPacket),
          optimizeForLatency: true,
        });
        decoderConfigured = true;
      } catch (_) {
        if (hasJMuxer) {
          useJMuxer = true;
          return;
        }
        preferredMode = 'png';
        sendWs({ type: 'mode', mode: 'png' });
        return;
      }
    }

    if (!decoderConfigured || !videoDecoder || videoDecoder.state !== 'configured') return;
    if (!hasDecodedKeyFrame && !isKey) return;

    let chunkBytes = payload;
    if (isKey && configPacket) {
      chunkBytes = new Uint8Array(configPacket.length + payload.length);
      chunkBytes.set(configPacket, 0);
      chunkBytes.set(payload, configPacket.length);
    }

    try {
      // Never drop individual H.264 P-frames (causes freezing until next keyframe!)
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

  // Accurate Real-Time <10ms Touch & Drag mapping onto Android (works on both Canvas and Video)
  let pointerStart = null;
  let lastMoveSentAt = 0;

  function toAndroidCoords(targetEl, clientX, clientY) {
    const rect = targetEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    // Always use actual live rendered frame dimensions so auto-rotated videos have exact seek-bar coordinates!
    const liveW =
      targetEl === canvas && canvas.width > 0
        ? canvas.width
        : targetEl === videoEl && videoEl.videoWidth > 0
          ? videoEl.videoWidth
          : screenSize.width;
    const liveH =
      targetEl === canvas && canvas.height > 0
        ? canvas.height
        : targetEl === videoEl && videoEl.videoHeight > 0
          ? videoEl.videoHeight
          : screenSize.height;

    const aspect = liveW / liveH;
    let drawW = rect.width;
    let drawH = rect.height;
    let offX = 0;
    let offY = 0;
    if (rect.width / rect.height > aspect) {
      drawW = rect.height * aspect;
      offX = (rect.width - drawW) / 2;
    } else {
      drawH = rect.width / aspect;
      offY = (rect.height - drawH) / 2;
    }
    const nx = Math.min(1, Math.max(0, (clientX - rect.left - offX) / drawW));
    const ny = Math.min(1, Math.max(0, (clientY - rect.top - offY) / drawH));
    return {
      nx,
      ny,
      x: Math.round(nx * liveW),
      y: Math.round(ny * liveH),
    };
  }

  function attachTouchHandlers(el) {
    // Prevent iOS Safari from hijacking horizontal video seek-bar drags as page swipe gestures!
    el.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
    el.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });

    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (el === videoEl && videoEl.paused) videoEl.play().catch(() => {});
      try {
        el.setPointerCapture(e.pointerId);
      } catch (_) {}
      const pt = toAndroidCoords(el, e.clientX, e.clientY);
      if (!pt) return;
      pointerStart = { ...pt, time: performance.now(), el };
      if (instantTouchEnabled) {
        sendWs({ type: 'touch', action: 'down', nx: pt.nx, ny: pt.ny });
      }
    });

    el.addEventListener('pointermove', (e) => {
      if (!pointerStart || !instantTouchEnabled) return;
      const now = performance.now();
      if (now - lastMoveSentAt < 12) return; // ~80Hz ultra-smooth seek-bar & drag tracking
      lastMoveSentAt = now;
      const pt = toAndroidCoords(el, e.clientX, e.clientY);
      if (pt) {
        sendWs({ type: 'touch', action: 'move', nx: pt.nx, ny: pt.ny });
      }
    });

    el.addEventListener('pointerup', (e) => {
      if (!pointerStart) return;
      const end = toAndroidCoords(el, e.clientX, e.clientY);
      const start = pointerStart;
      pointerStart = null;
      if (!end) return;

      if (instantTouchEnabled) {
        sendWs({ type: 'touch', action: 'up', nx: end.nx, ny: end.ny });
        return;
      }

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

    el.addEventListener('pointercancel', (e) => {
      if (pointerStart && instantTouchEnabled) {
        const pt = toAndroidCoords(el, e.clientX, e.clientY) || pointerStart;
        sendWs({ type: 'touch', action: 'up', nx: pt.nx, ny: pt.ny });
      }
      pointerStart = null;
    });
  }

  attachTouchHandlers(canvas);
  attachTouchHandlers(videoEl);

  // Hardware button controls (both bottom bar and fullscreen floating bar)
  document.querySelectorAll('[data-key]').forEach((btn) => {
    btn.addEventListener('click', () => {
      sendWs({ type: 'key', keyCode: btn.dataset.key });
    });
  });

  // 1-Tap Immersive Fullscreen Mode + Draggable & Collapsible Assistive Orb
  function setFsMenuOpen(open) {
    if (!fsMenu || !fsFloatWrap) return;
    fsMenu.classList.toggle('hidden', !open);
    fsFloatWrap.classList.toggle('open', open);
  }

  function restoreOrbPosition() {
    if (!fsFloatWrap) return;
    try {
      const saved = JSON.parse(localStorage.getItem('idroid_orb_pos') || 'null');
      if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') {
        const x = Math.min(window.innerWidth - 48, Math.max(8, saved.x));
        const y = Math.min(window.innerHeight - 48, Math.max(8, saved.y));
        fsFloatWrap.style.left = `${x}px`;
        fsFloatWrap.style.top = `${y}px`;
        fsFloatWrap.style.right = 'auto';
        fsFloatWrap.style.alignItems = x < window.innerWidth / 2 ? 'flex-start' : 'flex-end';
      }
    } catch (_) {}
  }

  function setFullscreen(enabled, persist = true) {
    document.body.classList.toggle('is-fullscreen', enabled);
    if (fsFloatWrap) fsFloatWrap.classList.toggle('hidden', !enabled);
    setFsMenuOpen(false);
    if (persist) {
      try {
        localStorage.setItem('idroid_fullscreen', enabled ? '1' : '0');
      } catch (_) {}
    }
    if (enabled) {
      switchTab('screen');
      restoreOrbPosition();
      if (document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {});
      }
    } else if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  }

  if (fullscreenBtn) fullscreenBtn.addEventListener('click', () => setFullscreen(true));
  if (exitFullscreenBtn) exitFullscreenBtn.addEventListener('click', () => setFullscreen(false));
  if (fsRotateBtn && rotateBtn) {
    fsRotateBtn.addEventListener('click', () => {
      setFsMenuOpen(false);
      rotateBtn.click();
    });
  }
  if (fsKeyboardBtn) {
    fsKeyboardBtn.addEventListener('click', () => {
      setFsMenuOpen(false);
      keyboardModal.classList.remove('hidden');
      textSendInput.focus();
    });
  }
  if (fsAppsBtn) {
    fsAppsBtn.addEventListener('click', () => {
      setFullscreen(false, false);
      switchTab('apps');
    });
  }
  if (fsInstallBtn) {
    fsInstallBtn.addEventListener('click', () => {
      setFullscreen(false, false);
      switchTab('install');
    });
  }

  // Drag the Assistive Orb anywhere on screen; quick tap toggles Hide/Show menu
  if (fsOrbBtn && fsFloatWrap) {
    let orbDrag = null;
    fsOrbBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      try {
        fsOrbBtn.setPointerCapture(e.pointerId);
      } catch (_) {}
      const rect = fsFloatWrap.getBoundingClientRect();
      orbDrag = {
        startX: e.clientX,
        startY: e.clientY,
        origLeft: rect.left,
        origTop: rect.top,
        moved: false,
      };
      fsFloatWrap.classList.add('dragging');
    });

    fsOrbBtn.addEventListener('pointermove', (e) => {
      if (!orbDrag) return;
      const dx = e.clientX - orbDrag.startX;
      const dy = e.clientY - orbDrag.startY;
      if (Math.hypot(dx, dy) > 6) orbDrag.moved = true;
      if (!orbDrag.moved) return;

      const maxX = window.innerWidth - 46;
      const maxY = window.innerHeight - 46;
      const nextX = Math.min(maxX, Math.max(6, orbDrag.origLeft + dx));
      const nextY = Math.min(maxY, Math.max(6, orbDrag.origTop + dy));
      fsFloatWrap.style.left = `${nextX}px`;
      fsFloatWrap.style.top = `${nextY}px`;
      fsFloatWrap.style.right = 'auto';
      fsFloatWrap.style.alignItems = nextX < window.innerWidth / 2 ? 'flex-start' : 'flex-end';
    });

    fsOrbBtn.addEventListener('pointerup', (e) => {
      if (!orbDrag) return;
      const wasMoved = orbDrag.moved;
      orbDrag = null;
      fsFloatWrap.classList.remove('dragging');
      if (wasMoved) {
        const rect = fsFloatWrap.getBoundingClientRect();
        try {
          localStorage.setItem('idroid_orb_pos', JSON.stringify({ x: rect.left, y: rect.top }));
        } catch (_) {}
      } else {
        const isCurrentlyOpen = !fsMenu.classList.contains('hidden');
        setFsMenuOpen(!isCurrentlyOpen);
      }
    });

    // Auto-collapse menu when user taps back onto the Android screen
    [canvas, videoEl].forEach((el) => {
      el.addEventListener('pointerdown', () => setFsMenuOpen(false));
    });
  }

  // Default to Fullscreen automatically on mobile (and remember user's preference)
  const savedFs = localStorage.getItem('idroid_fullscreen');
  if (savedFs === '1' || (savedFs === null && window.innerWidth <= 900)) {
    setFullscreen(true, false);
  }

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
          setFullscreen(true, false);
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
    if (
      !lower.endsWith('.apk') &&
      !lower.endsWith('.xapk') &&
      !lower.endsWith('.apks') &&
      !lower.endsWith('.zip')
    ) {
      showToast('Please select a .apk, .xapk, .apks, or .zip file');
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
