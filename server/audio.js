const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const WebSocket = require('ws');

// Binary frame type 0x04 = Int16LE Stereo PCM audio chunk
const FRAME_AUDIO_PCM = 0x04;

class AudioStreamer {
  constructor() {
    this.clients = new Set();
    this.proc = null;
    this.sampleRate = 44100;
    this.channels = 2;
    this.pcmBuf = Buffer.alloc(0);
    // ~40ms chunks at 44100Hz 2ch 16-bit (~7056 bytes, aligned to 4 bytes per stereo frame)
    this.chunkBytes = 7056;
  }

  getExePath() {
    const p = path.join(__dirname, 'bin', 'audio-capture.exe');
    return fs.existsSync(p) ? p : null;
  }

  subscribe(ws) {
    if (!this.getExePath()) {
      this.sendJson(ws, { type: 'audioMeta', available: false });
      return;
    }
    this.clients.add(ws);
    this.sendJson(ws, {
      type: 'audioMeta',
      available: true,
      sampleRate: this.sampleRate,
      channels: this.channels,
    });
    if (!this.proc) {
      this.start();
    }
  }

  unsubscribe(ws) {
    this.clients.delete(ws);
    if (this.clients.size === 0) {
      this.stop();
    }
  }

  sendJson(ws, obj) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
    }
  }

  broadcastMeta() {
    const payload = JSON.stringify({
      type: 'audioMeta',
      available: true,
      sampleRate: this.sampleRate,
      channels: this.channels,
    });
    for (const c of this.clients) {
      if (c.readyState === WebSocket.OPEN) c.send(payload);
    }
  }

  broadcastPcm(pcmChunk) {
    const packet = Buffer.allocUnsafe(1 + pcmChunk.length);
    packet[0] = FRAME_AUDIO_PCM;
    pcmChunk.copy(packet, 1);

    for (const c of this.clients) {
      if (c.readyState === WebSocket.OPEN && c.bufferedAmount < 512 * 1024) {
        c.send(packet, { binary: true });
      }
    }
  }

  start() {
    const exe = this.getExePath();
    if (!exe || this.proc) return;
    this.pcmBuf = Buffer.alloc(0);

    const proc = spawn(exe, [], { stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = proc;

    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      const match = text.match(/AUDIO_FMT:(\d+):(\d+):(\d+)/);
      if (match) {
        this.sampleRate = parseInt(match[1], 10) || 44100;
        const srcCh = parseInt(match[2], 10) || 2;
        this.channels = srcCh >= 2 ? 2 : 1;
        // ~40ms aligned chunk
        const frameBytes = this.channels * 2;
        this.chunkBytes = Math.max(frameBytes * 512, Math.round((this.sampleRate * 0.04)) * frameBytes);
        this.broadcastMeta();
      }
    });

    proc.stdout.on('data', (chunk) => {
      if (this.clients.size === 0) return;
      this.pcmBuf = Buffer.concat([this.pcmBuf, chunk]);
      while (this.pcmBuf.length >= this.chunkBytes) {
        const slice = Buffer.from(this.pcmBuf.subarray(0, this.chunkBytes));
        this.pcmBuf = this.pcmBuf.subarray(this.chunkBytes);
        this.broadcastPcm(slice);
      }
    });

    proc.on('close', () => {
      if (this.proc === proc) this.proc = null;
      if (this.clients.size > 0) {
        setTimeout(() => {
          if (this.clients.size > 0 && !this.proc) this.start();
        }, 1500);
      }
    });

    proc.on('error', () => {
      if (this.proc === proc) this.proc = null;
    });
  }

  stop() {
    if (this.proc) {
      try {
        this.proc.kill();
      } catch (_) {}
      this.proc = null;
    }
    this.pcmBuf = Buffer.alloc(0);
  }
}

module.exports = { AudioStreamer };
