const WebSocket = require('ws');
const { ScrcpySession } = require('./scrcpy');

// Binary frame type header (1 byte):
// 0x01 = PNG frame (legacy fallback)
// 0x03 = Framed scrcpy H.264 Access Unit: [0x03][flagByte: 1=config, 2=key, 0=delta][payload]
const FRAME_PNG = 0x01;
const FRAME_SCRCPY_H264 = 0x03;

class ScreenStreamer {
  constructor(adb) {
    this.adb = adb;
    this.clients = new Set();
    this.mode = 'auto'; // 'auto' | 'h264' | 'png'
    this.activeMode = null;
    this.running = false;
    this.scrcpy = null;
    this.pngLoopActive = false;
    this.restartTimer = null;
  }

  addClient(ws, preferredMode = 'auto') {
    ws.streamPreference = preferredMode;
    this.clients.add(ws);

    this.sendJson(ws, {
      type: 'meta',
      screenSize: this.adb.screenSize,
      mode: this.activeMode || this.mode,
      connected: Boolean(this.adb.deviceSerial),
      instantTouch: Boolean(this.scrcpy && this.scrcpy.running),
    });

    if (!this.running) {
      this.start();
    } else if (this.activeMode === 'h264' && preferredMode !== 'png') {
      // Restart scrcpy cleanly (~250ms) so newly connected client gets fresh SPS/PPS + IDR keyframe immediately
      this.restartStream();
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
    this.mode = newMode;
    if (this.clients.size > 0) {
      this.stop();
      this.start();
    }
  }

  restartStream() {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.clients.size > 0) {
        this.stop();
        this.start();
      }
    }, 80);
  }

  injectTouch(action, normX, normY) {
    if (this.scrcpy && this.scrcpy.running) {
      return this.scrcpy.injectTouch(action, normX, normY);
    }
    return false;
  }

  injectKey(keyCode) {
    if (this.scrcpy && this.scrcpy.running) {
      if (this.scrcpy.injectKey(keyCode)) return true;
    }
    return this.adb.keyEvent(keyCode);
  }

  injectText(text) {
    if (this.scrcpy && this.scrcpy.running) {
      if (this.scrcpy.injectText(text)) return true;
    }
    return this.adb.inputText(text);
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

  broadcastPacket(frameType, flagByte, data) {
    const headerLen = flagByte === null ? 1 : 2;
    const packet = Buffer.allocUnsafe(headerLen + data.length);
    packet[0] = frameType;
    if (flagByte !== null) packet[1] = flagByte;
    data.copy(packet, headerLen);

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
      setTimeout(() => {
        if (this.running && this.clients.size > 0 && !this.adb.deviceSerial) {
          this.running = false;
          this.start();
        }
      }, 3000);
      return;
    }

    const allSupportH264 = [...this.clients].every((c) => c.streamPreference !== 'png');
    if (this.mode === 'png' || (this.mode === 'auto' && !allSupportH264)) {
      this.startPngLoop();
      return;
    }

    // Start real 60 FPS scrcpy-server video + <10ms touch session!
    try {
      this.activeMode = 'h264';
      const session = new ScrcpySession(this.adb);
      this.scrcpy = session;

      session.on('meta', ({ width, height }) => {
        this.broadcastJson({
          type: 'meta',
          screenSize: { width, height },
          mode: 'h264',
          connected: true,
          instantTouch: true,
        });
      });

      session.on('packet', ({ isConfig, isKey, payload }) => {
        if (!this.running || this.activeMode !== 'h264') return;
        const flag = isConfig ? 0x01 : isKey ? 0x02 : 0x00;
        this.broadcastPacket(FRAME_SCRCPY_H264, flag, payload);
      });

      session.on('close', () => {
        if (this.scrcpy === session) this.scrcpy = null;
        if (this.running && this.clients.size > 0 && this.activeMode === 'h264') {
          this.running = false;
          setTimeout(() => {
            if (this.clients.size > 0 && !this.running) this.start();
          }, 500);
        }
      });

      await session.start();
    } catch (err) {
      if (this.scrcpy) {
        this.scrcpy.stop();
        this.scrcpy = null;
      }
      this.broadcastJson({
        type: 'notice',
        message: `Fallback to compat mode: ${err.message}`,
      });
      this.startPngLoop();
    }
  }

  stop() {
    this.running = false;
    this.activeMode = null;
    this.pngLoopActive = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.scrcpy) {
      this.scrcpy.removeAllListeners();
      this.scrcpy.stop();
      this.scrcpy = null;
    }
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
      instantTouch: false,
    });

    while (this.running && this.pngLoopActive && this.clients.size > 0) {
      const t0 = Date.now();
      try {
        const png = await this.adb.capturePngBuffer();
        this.broadcastPacket(FRAME_PNG, null, png);
      } catch (_) {
        await this.adb.ensureConnected();
        await new Promise((r) => setTimeout(r, 800));
        continue;
      }
      const elapsed = Date.now() - t0;
      await new Promise((r) => setTimeout(r, Math.max(30, 120 - elapsed)));
    }

    this.pngLoopActive = false;
  }
}

module.exports = { ScreenStreamer };
