const { spawn } = require('child_process');
const net = require('net');
const path = require('path');
const fs = require('fs');
const EventEmitter = require('events');

const SCRCPY_VERSION = '2.7';
const REMOTE_PATH = '/data/local/tmp/scrcpy-server.jar';
const LOCAL_PORT = 27183;

const ANDROID_KEYCODES = {
  KEYCODE_HOME: 3,
  KEYCODE_BACK: 4,
  KEYCODE_VOLUME_UP: 24,
  KEYCODE_VOLUME_DOWN: 25,
  KEYCODE_POWER: 26,
  KEYCODE_ENTER: 66,
  KEYCODE_DEL: 67,
  KEYCODE_APP_SWITCH: 187,
  KEYCODE_WAKEUP: 224,
};

class ScrcpySession extends EventEmitter {
  constructor(adb) {
    super();
    this.adb = adb;
    this.serverProc = null;
    this.videoSock = null;
    this.ctrlSock = null;
    this.running = false;
    this.videoWidth = 720;
    this.videoHeight = 1280;
    this.configPacket = null;
    this.buf = Buffer.alloc(0);
    this.state = 'dummy'; // 'dummy' | 'codec' | 'header' | 'payload'
    this.curPtsFlags = 0n;
    this.curSize = 0;
  }

  findServerBinary() {
    const candidates = [
      path.join(__dirname, 'bin', `scrcpy-server-v${SCRCPY_VERSION}`),
      path.join(__dirname, '..', 'tools', `scrcpy-server-v${SCRCPY_VERSION}`),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return null;
  }

  async start() {
    if (this.running) return true;
    const jarPath = this.findServerBinary();
    if (!jarPath) {
      throw new Error('scrcpy-server binary not found');
    }
    if (!this.adb.deviceSerial) {
      throw new Error('No ADB device connected');
    }

    this.running = true;
    this.buf = Buffer.alloc(0);
    this.state = 'dummy';
    this.configPacket = null;

    // 1. Push scrcpy-server.jar & set up ADB port forward
    await this.adb.exec(['push', jarPath, REMOTE_PATH], 15000);
    await this.adb.exec(['forward', `tcp:${LOCAL_PORT}`, 'localabstract:scrcpy'], 8000);

    // 2. Launch scrcpy-server inside Android
    const args = [
      '-s',
      this.adb.deviceSerial,
      'shell',
      `CLASSPATH=${REMOTE_PATH}`,
      'app_process',
      '/',
      'com.genymobile.scrcpy.Server',
      SCRCPY_VERSION,
      'tunnel_forward=true',
      'audio=false',
      'control=true',
      'max_size=720',
      'max_fps=30',
      'video_bit_rate=1800000',
      'video_codec_options=i-frame-interval=2',
      'send_device_meta=false',
      'send_frame_meta=true',
      'send_dummy_byte=true',
      'send_codec_meta=true',
      'cleanup=false',
    ];

    this.serverProc = spawn(this.adb.adbPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    this.serverProc.on('close', () => {
      if (this.running) {
        this.stop();
        this.emit('close');
      }
    });

    // 3. Connect video socket, then control socket (retry briefly while server binds)
    await this.connectSockets();
    return true;
  }

  async connectSockets() {
    let lastErr = null;
    for (let attempt = 0; attempt < 15 && this.running; attempt++) {
      await new Promise((r) => setTimeout(r, 200));
      try {
        await new Promise((resolve, reject) => {
          const vSock = net.connect(LOCAL_PORT, '127.0.0.1');
          vSock.setNoDelay(true);

          const onErr = (err) => {
            vSock.destroy();
            reject(err);
          };
          vSock.once('error', onErr);

          vSock.once('connect', () => {
            // Wait for dummy byte (0x00) to confirm scrcpy server accepted socket
            vSock.once('data', (firstChunk) => {
              vSock.removeListener('error', onErr);
              this.videoSock = vSock;

              // Immediately open second socket for real-time 10ms control/touch injection
              const cSock = net.connect(LOCAL_PORT, '127.0.0.1');
              cSock.setNoDelay(true);
              cSock.on('error', () => {});
              cSock.on('close', () => {
                this.ctrlSock = null;
              });
              this.ctrlSock = cSock;

              vSock.on('data', (chunk) => this.onVideoData(chunk));
              vSock.on('close', () => {
                if (this.running) {
                  this.stop();
                  this.emit('close');
                }
              });
              vSock.on('error', () => {});

              // Process the first chunk we already read
              this.onVideoData(firstChunk);
              resolve();
            });
          });
        });
        return;
      } catch (err) {
        lastErr = err;
      }
    }
    this.stop();
    throw lastErr || new Error('Failed to connect to scrcpy-server');
  }

  onVideoData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);

    while (this.running) {
      if (this.state === 'dummy') {
        if (this.buf.length < 1) return;
        this.buf = this.buf.subarray(1);
        this.state = 'codec';
      } else if (this.state === 'codec') {
        if (this.buf.length < 12) return;
        // 4 bytes codecId ("h264"), 4 bytes width, 4 bytes height
        this.videoWidth = this.buf.readUInt32BE(4);
        this.videoHeight = this.buf.readUInt32BE(8);
        this.buf = this.buf.subarray(12);
        this.state = 'header';
        this.emit('meta', { width: this.videoWidth, height: this.videoHeight });
      } else if (this.state === 'header') {
        if (this.buf.length < 12) return;
        this.curPtsFlags = this.buf.readBigUInt64BE(0);
        this.curSize = this.buf.readUInt32BE(8);
        this.buf = this.buf.subarray(12);
        if (this.curSize === 0 || this.curSize > 16 * 1024 * 1024) {
          this.stop();
          this.emit('close');
          return;
        }
        this.state = 'payload';
      } else if (this.state === 'payload') {
        if (this.buf.length < this.curSize) return;
        const payload = Buffer.from(this.buf.subarray(0, this.curSize));
        this.buf = this.buf.subarray(this.curSize);
        this.state = 'header';

        const isConfig = (this.curPtsFlags & (1n << 63n)) !== 0n;
        const isKey = (this.curPtsFlags & (1n << 62n)) !== 0n;

        if (isConfig) {
          this.configPacket = payload;
        }
        this.emit('packet', { isConfig, isKey, payload });
      }
    }
  }

  updateVideoDimensions(width, height) {
    if (width > 0 && height > 0) {
      this.videoWidth = width;
      this.videoHeight = height;
    }
  }

  // Real-time <10ms touch injection (DOWN=0, UP=1, MOVE=2)
  injectTouch(actionName, normX, normY) {
    if (!this.ctrlSock || this.ctrlSock.destroyed || !this.ctrlSock.writable) return false;
    const actionMap = { down: 0, up: 1, move: 2 };
    const action = actionMap[actionName];
    if (action === undefined) return false;

    const x = Math.max(0, Math.min(this.videoWidth - 1, Math.round(normX * this.videoWidth)));
    const y = Math.max(0, Math.min(this.videoHeight - 1, Math.round(normY * this.videoHeight)));

    const msg = Buffer.alloc(32);
    msg.writeUInt8(2, 0); // SC_CONTROL_MSG_TYPE_INJECT_TOUCH_EVENT
    msg.writeUInt8(action, 1);
    msg.writeBigInt64BE(-1n, 2); // POINTER_ID_GENERIC_FINGER
    msg.writeInt32BE(x, 10);
    msg.writeInt32BE(y, 14);
    msg.writeUInt16BE(this.videoWidth, 18);
    msg.writeUInt16BE(this.videoHeight, 20);
    msg.writeUInt16BE(action === 1 ? 0x0000 : 0xffff, 22); // pressure
    msg.writeInt32BE(0, 24); // actionButton
    msg.writeInt32BE(0, 28); // buttons

    this.ctrlSock.write(msg);
    return true;
  }

  // Real-time <10ms hardware key injection
  injectKey(keyName) {
    if (!this.ctrlSock || this.ctrlSock.destroyed || !this.ctrlSock.writable) return false;
    const keycode = ANDROID_KEYCODES[keyName];
    if (!keycode) return false;

    for (const action of [0, 1]) {
      const msg = Buffer.alloc(14);
      msg.writeUInt8(0, 0); // SC_CONTROL_MSG_TYPE_INJECT_KEYCODE
      msg.writeUInt8(action, 1);
      msg.writeInt32BE(keycode, 2);
      msg.writeInt32BE(0, 6); // repeat
      msg.writeInt32BE(0, 10); // metastate
      this.ctrlSock.write(msg);
    }
    return true;
  }

  // Instant text injection via scrcpy TYPE_INJECT_TEXT (1)
  injectText(text) {
    if (!this.ctrlSock || this.ctrlSock.destroyed || !this.ctrlSock.writable) return false;
    if (typeof text !== 'string' || !text.length) return false;
    const textBuf = Buffer.from(text, 'utf8');
    const msg = Buffer.alloc(5 + textBuf.length);
    msg.writeUInt8(1, 0); // SC_CONTROL_MSG_TYPE_INJECT_TEXT
    msg.writeUInt32BE(textBuf.length, 1);
    textBuf.copy(msg, 5);
    this.ctrlSock.write(msg);
    return true;
  }

  stop() {
    this.running = false;
    if (this.ctrlSock) {
      try {
        this.ctrlSock.destroy();
      } catch (_) {}
      this.ctrlSock = null;
    }
    if (this.videoSock) {
      try {
        this.videoSock.destroy();
      } catch (_) {}
      this.videoSock = null;
    }
    if (this.serverProc) {
      try {
        this.serverProc.kill();
      } catch (_) {}
      this.serverProc = null;
    }
    this.buf = Buffer.alloc(0);
  }
}

module.exports = { ScrcpySession };
