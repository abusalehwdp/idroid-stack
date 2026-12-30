const WebSocket = require('ws');

// Binary frame type header (1 byte):
// 0x01 = PNG frame (universal mode)
// 0x02 = H.264 Annex-B NAL unit (fast WebCodecs mode)
const FRAME_PNG = 0x01;
const FRAME_H264 = 0x02;

class ScreenStreamer {
  constructor(adb) {
    this.adb = adb;
    this.clients = new Set();
    this.mode = 'auto'; // 'auto' | 'h264' | 'png'
    this.activeMode = null;
    this.running = false;
    this.h264Proc = null;
    this.h264RestartTimer = null;
    this.pngLoopActive = false;
    this.nalBuffer = Buffer.alloc(0);
    this.nalFlushTimer = null;
    this.lastSps = null;
    this.lastPps = null;
  }

  addClient(ws, preferredMode = 'auto') {
    ws.streamPreference = preferredMode;
    this.clients.add(ws);

    // Send initial metadata
    this.sendJson(ws, {
      type: 'meta',
      screenSize: this.adb.screenSize,
      mode: this.activeMode || this.mode,
      connected: Boolean(this.adb.deviceSerial),
    });

    if (!this.running) {
      this.start();
    } else if (this.activeMode === 'h264' && preferredMode !== 'png') {
      // Restart screenrecord cleanly so the newly joined client immediately gets SPS + PPS + fresh IDR keyframe
      if (this.h264Proc) {
        try {
          this.h264Proc.kill();
        } catch (_) {}
      }
    } else if (preferredMode === 'png' && this.activeMode === 'h264') {
      this.stop();
      this.start();
    }
  }

  removeClient(ws) {
    this.clients.delete(ws);
    if (this.clients.size === 0) {
      this.stop();
    }
  }

  setMode(newMode) {
    if (!['auto', 'h264', 'png'].includes(newMode)) return;
    if (this.mode === newMode && this.running) return;
    this.mode = newMode;
    if (this.clients.size > 0) {
      this.stop();
      this.start();
    }
  }

  sendJson(ws, obj) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
    }
  }

  broadcastJson(obj) {
    const payload = JSON.stringify(obj);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }

  sendBinary(ws, frameType, data) {
    if (ws.readyState !== WebSocket.OPEN) return;
    // Skip frames if client buffer is congested so latency never builds up
    if (ws.bufferedAmount > 1.5 * 1024 * 1024) return;
    const packet = Buffer.allocUnsafe(1 + data.length);
    packet[0] = frameType;
    data.copy(packet, 1);
    ws.send(packet, { binary: true });
  }

  broadcastBinary(frameType, data) {
    const packet = Buffer.allocUnsafe(1 + data.length);
    packet[0] = frameType;
    data.copy(packet, 1);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN && client.bufferedAmount < 1.5 * 1024 * 1024) {
        client.send(packet, { binary: true });
      }
    }
  }

  async start() {
    if (this.running) return;
    this.running = true;

    const status = await this.adb.ensureConnected();
    if (!status.connected) {
      this.broadcastJson({
        type: 'status',
        connected: false,
        message:
          status.error ||
          'Android device not detected. Open BlueStacks/Redroid and enable ADB.',
      });
      // Retry connection every 3 seconds while clients are watching
      setTimeout(() => {
        if (this.running && this.clients.size > 0 && !this.adb.deviceSerial) {
          this.running = false;
          this.start();
        }
      }, 3000);
      return;
    }

    this.broadcastJson({
      type: 'meta',
      screenSize: this.adb.screenSize,
      connected: true,
    });

    // Check if any client explicitly requires png (e.g., no WebCodecs support)
    const allSupportH264 = [...this.clients].every((c) => c.streamPreference !== 'png');

    if (this.mode === 'png' || !allSupportH264) {
      this.startPngLoop();
    } else {
      this.startH264WithFallback();
    }
  }

  stop() {
    this.running = false;
    this.activeMode = null;
    this.pngLoopActive = false;
    if (this.h264RestartTimer) {
      clearTimeout(this.h264RestartTimer);
      this.h264RestartTimer = null;
    }
    if (this.nalFlushTimer) {
      clearTimeout(this.nalFlushTimer);
      this.nalFlushTimer = null;
    }
    if (this.h264Proc) {
      try {
        this.h264Proc.kill();
      } catch (_) {}
      this.h264Proc = null;
    }
    this.nalBuffer = Buffer.alloc(0);
  }

  startH264WithFallback() {
    if (!this.running || !this.adb.deviceSerial) return;
    this.activeMode = 'h264';
    this.nalBuffer = Buffer.alloc(0);

    let receivedValidNal = false;
    const { proc, streamWidth, streamHeight } = this.adb.spawnH264Stream(
      this.adb.screenSize.width,
      this.adb.screenSize.height
    );
    this.h264Proc = proc;

    this.broadcastJson({
      type: 'meta',
      screenSize: this.adb.screenSize,
      streamSize: { width: streamWidth, height: streamHeight },
      mode: 'h264',
      connected: true,
    });

    // If no H.264 data arrives within 6s (some emulators block screenrecord), fallback to PNG loop
    const fallbackTimer = setTimeout(() => {
      if (!receivedValidNal && this.running && this.activeMode === 'h264') {
        try {
          proc.kill();
        } catch (_) {}
        this.h264Proc = null;
        this.broadcastJson({
          type: 'notice',
          message: 'Switched to Universal Frame Mode (emulator does not expose raw H.264 stream).',
        });
        this.startPngLoop();
      }
    }, 6000);

    // screenrecord has a 180s built-in limit; restart seamlessly at 170s
    this.h264RestartTimer = setTimeout(() => {
      if (this.running && this.activeMode === 'h264') {
        try {
          proc.kill();
        } catch (_) {}
      }
    }, 170000);

    const emitNal = (nal) => {
      receivedValidNal = true;
      clearTimeout(fallbackTimer);
      const nalType = this.getNalType(nal);
      if (nalType === 7) this.lastSps = nal;
      if (nalType === 8) this.lastPps = nal;
      this.broadcastBinary(FRAME_H264, nal);
    };

    proc.stdout.on('data', (chunk) => {
      if (!this.running || this.activeMode !== 'h264') return;
      this.nalBuffer = Buffer.concat([this.nalBuffer, chunk]);
      const nals = this.extractNalUnits();
      for (const nal of nals) {
        emitNal(nal);
      }

      // Flush the trailing NAL unit after 15ms of silence so the final frame after a tap never gets stuck
      if (this.nalFlushTimer) clearTimeout(this.nalFlushTimer);
      if (this.nalBuffer.length > 4) {
        this.nalFlushTimer = setTimeout(() => {
          this.nalFlushTimer = null;
          if (!this.running || this.activeMode !== 'h264') return;
          const trailing = this.flushTrailingNal();
          if (trailing) emitNal(trailing);
        }, 15);
      }
    });

    proc.on('close', () => {
      clearTimeout(fallbackTimer);
      if (this.h264RestartTimer) {
        clearTimeout(this.h264RestartTimer);
        this.h264RestartTimer = null;
      }
      if (!this.running || this.clients.size === 0) return;

      if (this.activeMode === 'h264') {
        if (receivedValidNal) {
          // Seamless restart after 170s limit or brief disconnect
          setTimeout(() => {
            if (this.running && this.activeMode === 'h264') {
              this.startH264WithFallback();
            }
          }, 150);
        } else {
          this.startPngLoop();
        }
      }
    });
  }

  // Extract Annex-B NAL units starting with 0x00 0x00 0x00 0x01 or 0x00 0x00 0x01
  extractNalUnits() {
    const units = [];
    const buf = this.nalBuffer;
    const starts = [];

    for (let i = 0; i < buf.length - 3; i++) {
      if (buf[i] === 0 && buf[i + 1] === 0) {
        if (buf[i + 2] === 1) {
          starts.push(i);
          i += 2;
        } else if (buf[i + 2] === 0 && buf[i + 3] === 1) {
          starts.push(i);
          i += 3;
        }
      }
    }

    if (starts.length >= 2) {
      for (let j = 0; j < starts.length - 1; j++) {
        const unit = buf.subarray(starts[j], starts[j + 1]);
        if (unit.length > 4) {
          units.push(Buffer.from(unit));
        }
      }
      this.nalBuffer = Buffer.from(buf.subarray(starts[starts.length - 1]));
    } else if (buf.length > 4 * 1024 * 1024) {
      // Safety cap
      this.nalBuffer = Buffer.alloc(0);
    }
    return units;
  }

  flushTrailingNal() {
    const buf = this.nalBuffer;
    if (buf.length < 5) return null;
    for (let i = 0; i < buf.length - 3; i++) {
      if (buf[i] === 0 && buf[i + 1] === 0 && (buf[i + 2] === 1 || (buf[i + 2] === 0 && buf[i + 3] === 1))) {
        const unit = Buffer.from(buf.subarray(i));
        this.nalBuffer = Buffer.alloc(0);
        return unit;
      }
    }
    return null;
  }

  getNalType(nal) {
    if (nal.length < 5) return -1;
    const offset = nal[2] === 1 ? 3 : 4;
    return nal[offset] & 0x1f;
  }

  async startPngLoop() {
    if (this.pngLoopActive) return;
    this.activeMode = 'png';
    this.pngLoopActive = true;

    this.broadcastJson({
      type: 'meta',
      screenSize: this.adb.screenSize,
      mode: 'png',
      connected: true,
    });

    while (this.running && this.pngLoopActive && this.clients.size > 0) {
      const t0 = Date.now();
      try {
        const png = await this.adb.capturePngBuffer();
        this.broadcastBinary(FRAME_PNG, png);
      } catch (err) {
        await this.adb.ensureConnected();
        await new Promise((r) => setTimeout(r, 800));
        continue;
      }
      const elapsed = Date.now() - t0;
      const delay = Math.max(30, 120 - elapsed);
      await new Promise((r) => setTimeout(r, delay));
    }

    this.pngLoopActive = false;
  }
}

module.exports = { ScreenStreamer };
