const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const COMMON_ADB_PATHS = [
  process.env.ADB_PATH,
  // BlueStacks 5
  'C:\\Program Files\\BlueStacks_nxt\\HD-Adb.exe',
  'C:\\Program Files (x86)\\BlueStacks_nxt\\HD-Adb.exe',
  // Android SDK
  path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
  // LDPlayer / MuMu / Nox
  'C:\\LDPlayer\\LDPlayer9\\adb.exe',
  'C:\\Program Files\\Netease\\MuMuPlayerGlobal-12.0\\shell\\adb.exe',
  'C:\\Program Files\\Nox\\bin\\nox_adb.exe',
  // Linux / macOS
  '/usr/bin/adb',
  '/usr/local/bin/adb',
].filter(Boolean);

function resolveAdbBinary() {
  for (const candidate of COMMON_ADB_PATHS) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return 'adb';
}

class AdbController {
  constructor() {
    this.adbPath = resolveAdbBinary();
    this.target = process.env.ADB_TARGET || '127.0.0.1:5555';
    this.deviceSerial = null;
    this.screenSize = { width: 720, height: 1280 };
    this.shellProc = null;
  }

  exec(args, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const fullArgs = this.deviceSerial ? ['-s', this.deviceSerial, ...args] : args;
      execFile(
        this.adbPath,
        fullArgs,
        { timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (err) {
            return reject(new Error(stderr?.trim() || err.message));
          }
          resolve({ stdout: stdout.toString(), stderr: stderr.toString() });
        }
      );
    });
  }

  execRaw(args, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      execFile(
        this.adbPath,
        args,
        { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (err) {
            return reject(new Error(stderr?.trim() || err.message));
          }
          resolve({ stdout: stdout.toString(), stderr: stderr.toString() });
        }
      );
    });
  }

  async ensureConnected() {
    try {
      const parseOnline = (stdout) =>
        stdout
          .split(/\r?\n/)
          .slice(1)
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('*'))
          .map((line) => {
            const [serial, state] = line.split(/\s+/);
            return { serial, state };
          })
          .filter((d) => d.state === 'device');

      let online = parseOnline((await this.execRaw(['devices'], 3000)).stdout);

      // Only attempt network connect if no target device is online yet
      if (this.target && !online.some((d) => d.serial === this.target)) {
        await this.execRaw(['connect', this.target], 2000).catch(() => {});
        online = parseOnline((await this.execRaw(['devices'], 3000)).stdout);
      }

      if (online.length === 0) {
        this.deviceSerial = null;
        this.closeShell();
        return { connected: false, devices: [], adbPath: this.adbPath, target: this.target };
      }

      // Prefer configured target if online, otherwise first available device
      const preferred = online.find((d) => d.serial === this.target) || online[0];
      const changed = this.deviceSerial !== preferred.serial;
      this.deviceSerial = preferred.serial;

      // Verify ADB shell is actually open (BlueStacks returns "error: closed" when ADB setting is OFF)
      try {
        await this.exec(['shell', 'echo', 'ok'], 3000);
      } catch (probeErr) {
        this.deviceSerial = null;
        this.closeShell();
        const isClosed = /closed/i.test(probeErr.message);
        return {
          connected: false,
          devices: [],
          adbPath: this.adbPath,
          target: this.target,
          error: isClosed
            ? 'BlueStacks ADB is turned OFF. Open BlueStacks → Settings → Advanced → turn ON Android Debug Bridge (ADB).'
            : probeErr.message,
        };
      }

      if (changed || !this.screenSize.detected) {
        // Keep Android touch debug trails off & allow unknown-source APK installs inside Android
        this.exec(['shell', 'settings', 'put', 'system', 'pointer_location', '0'], 3000).catch(() => {});
        this.exec(['shell', 'settings', 'put', 'system', 'show_touches', '0'], 3000).catch(() => {});
        this.exec(['shell', 'settings', 'put', 'secure', 'install_non_market_apps', '1'], 3000).catch(() => {});
        this.exec(['shell', 'appops', 'set', 'com.android.chrome', 'REQUEST_INSTALL_PACKAGES', 'allow'], 3000).catch(() => {});
        this.exec(['shell', 'appops', 'set', 'com.android.documentsui', 'REQUEST_INSTALL_PACKAGES', 'allow'], 3000).catch(() => {});
        await this.refreshScreenSize();
      }
      this.ensureShell();

      return {
        connected: true,
        serial: this.deviceSerial,
        devices: online,
        screenSize: this.screenSize,
        adbPath: this.adbPath,
      };
    } catch (err) {
      return {
        connected: false,
        error: err.message,
        adbPath: this.adbPath,
        target: this.target,
      };
    }
  }

  async refreshScreenSize() {
    try {
      const { stdout } = await this.exec(['shell', 'wm', 'size'], 5000);
      // Prefer Override size if present, else Physical size
      const matches = [...stdout.matchAll(/(\d+)x(\d+)/g)];
      if (matches.length > 0) {
        const last = matches[matches.length - 1];
        let width = parseInt(last[1], 10);
        let height = parseInt(last[2], 10);

        // Check orientation (0/2 portrait, 1/3 landscape)
        try {
          const rotOut = await this.exec(
            ['shell', 'dumpsys', 'input'],
            4000
          ).catch(() => ({ stdout: '' }));
          const orientMatch = rotOut.stdout.match(/SurfaceOrientation:\s*(\d)/);
          if (orientMatch) {
            const rot = parseInt(orientMatch[1], 10);
            if ((rot === 1 || rot === 3) && width < height) {
              [width, height] = [height, width];
            }
          }
        } catch (_) {}

        this.screenSize = { width, height, detected: true };
      }
    } catch (_) {}
    return this.screenSize;
  }

  ensureShell() {
    if (this.shellProc && !this.shellProc.killed) return;
    if (!this.deviceSerial) return;
    this.shellProc = spawn(this.adbPath, ['-s', this.deviceSerial, 'shell'], {
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    this.shellProc.on('exit', () => {
      this.shellProc = null;
    });
    this.shellProc.on('error', () => {
      this.shellProc = null;
    });
  }

  closeShell() {
    if (this.shellProc && !this.shellProc.killed) {
      try {
        this.shellProc.kill();
      } catch (_) {}
    }
    this.shellProc = null;
  }

  sendShellCommand(cmd) {
    if (!this.deviceSerial) return false;
    this.ensureShell();
    if (!this.shellProc || !this.shellProc.stdin.writable) return false;
    this.shellProc.stdin.write(`${cmd}\n`);
    return true;
  }

  tap(x, y) {
    const px = Math.max(0, Math.round(x));
    const py = Math.max(0, Math.round(y));
    return this.sendShellCommand(`input tap ${px} ${py}`);
  }

  swipe(x1, y1, x2, y2, durationMs = 220) {
    const a = Math.max(0, Math.round(x1));
    const b = Math.max(0, Math.round(y1));
    const c = Math.max(0, Math.round(x2));
    const d = Math.max(0, Math.round(y2));
    const dur = Math.min(2000, Math.max(50, Math.round(durationMs)));
    return this.sendShellCommand(`input swipe ${a} ${b} ${c} ${d} ${dur}`);
  }

  keyEvent(keyCode) {
    const allowed = new Set([
      'KEYCODE_BACK',
      'KEYCODE_HOME',
      'KEYCODE_APP_SWITCH',
      'KEYCODE_VOLUME_UP',
      'KEYCODE_VOLUME_DOWN',
      'KEYCODE_POWER',
      'KEYCODE_ENTER',
      'KEYCODE_DEL',
      'KEYCODE_WAKEUP',
    ]);
    if (!allowed.has(keyCode)) return false;
    return this.sendShellCommand(`input keyevent ${keyCode}`);
  }

  inputText(text) {
    if (typeof text !== 'string' || !text.length) return false;
    // Escape shell characters for Android `input text`
    const escaped = text
      .replace(/\\/g, '\\\\')
      .replace(/ /g, '%s')
      .replace(/["'`$&|;<>()]/g, '\\$&');
    return this.sendShellCommand(`input text "${escaped}"`);
  }

  async listApps() {
    const status = await this.ensureConnected();
    if (!status.connected) {
      throw new Error('Android device not connected');
    }

    // List 3rd party apps (-3) plus popular user-facing packages
    const { stdout } = await this.exec(['shell', 'pm', 'list', 'packages', '-3'], 10000);
    const packages = stdout
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/^package:/, ''))
      .filter(Boolean)
      .sort();

    return packages.map((pkg) => {
      const segments = pkg.split('.');
      const rawName = segments[segments.length - 1] || pkg;
      const friendly = rawName
        .replace(/[_-]+/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase());
      return {
        packageName: pkg,
        name: friendly,
      };
    });
  }

  // Stream APK bytes directly from Node RAM into Android /data/local/tmp/ via base64 pipe.
  // NEVER touches Windows disk -> Windows Security stays 100% ON and never deletes/blocks APKs!
  streamBufferToAndroid(buffer, remotePath) {
    return new Promise((resolve, reject) => {
      if (!this.deviceSerial) return reject(new Error('No device connected'));
      const proc = spawn(
        this.adbPath,
        ['-s', this.deviceSerial, 'shell', `base64 -d > ${remotePath}`],
        { stdio: ['pipe', 'pipe', 'pipe'] }
      );
      let errText = '';
      proc.stderr.on('data', (d) => {
        errText += d.toString();
      });
      proc.stdout.on('data', (d) => {
        errText += d.toString();
      });
      proc.on('error', reject);
      proc.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(errText.trim() || `Stream to Android failed (code ${code})`));
      });

      // Stream in 48KB raw chunks (64KB base64, exact multiple of 3 bytes so no mid-stream padding)
      const CHUNK = 49152;
      let offset = 0;
      const writeNext = () => {
        while (offset < buffer.length) {
          const slice = buffer.subarray(offset, Math.min(offset + CHUNK, buffer.length));
          offset += slice.length;
          const b64 = slice.toString('base64') + '\n';
          if (!proc.stdin.write(b64)) {
            proc.stdin.once('drain', writeNext);
            return;
          }
        }
        proc.stdin.end();
      };
      writeNext();
    });
  }

  async installRemoteApk(remoteApk) {
    try {
      const { stdout, stderr } = await this.exec(
        ['shell', 'pm', 'install', '-r', '-t', '-g', remoteApk],
        180000
      );
      const combined = `${stdout}\n${stderr}`.trim();
      if (/Success/i.test(combined)) {
        return { output: combined };
      }
      throw new Error(combined);
    } catch (_) {
      const { stdout, stderr } = await this.exec(
        ['shell', 'pm', 'install', '-r', '-t', remoteApk],
        180000
      );
      const combined = `${stdout}\n${stderr}`.trim();
      if (!/Success/i.test(combined)) {
        throw new Error(combined || 'APK installation failed');
      }
      return { output: combined };
    }
  }

  async installApkBuffer(buffer, originalName = 'app.apk') {
    const status = await this.ensureConnected();
    if (!status.connected) {
      throw new Error('Android device not connected. Start BlueStacks/Redroid and enable ADB.');
    }

    const lower = originalName.toLowerCase();
    const stamp = Date.now();
    const remoteFile = `/data/local/tmp/idroid_${stamp}.apk`;

    try {
      // Stream straight from RAM into Android (0 bytes written to Windows disk!)
      await this.streamBufferToAndroid(buffer, remoteFile);

      // Standard .apk or iOS-renamed .apk.zip -> install directly
      if (lower.endsWith('.apk') || lower.endsWith('.apk.zip')) {
        return await this.installRemoteApk(remoteFile);
      }

      // Split APK bundle (.xapk / .apks / .zip) -> extract & install 100% inside Android!
      const remoteDir = `/data/local/tmp/idroid_dir_${stamp}`;
      try {
        await this.exec(['shell', `mkdir -p ${remoteDir} && unzip -o ${remoteFile} -d ${remoteDir}`], 90000);
        const { stdout: findOut } = await this.exec(
          ['shell', `find ${remoteDir} -type f -name '*.apk'`],
          15000
        );
        const apks = findOut
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);

        if (apks.length === 0) {
          // Single APK saved with .zip extension
          return await this.installRemoteApk(remoteFile);
        }
        if (apks.length === 1) {
          return await this.installRemoteApk(apks[0]);
        }

        // Install multiple split APKs cleanly via pm install-create/write/commit
        const { stdout: sizesOut } = await this.exec(
          ['shell', `for f in ${apks.map((a) => `"${a}"`).join(' ')}; do stat -c %s "$f"; done`],
          15000
        );
        const sizes = sizesOut
          .split(/\r?\n/)
          .map((s) => parseInt(s.trim(), 10))
          .filter((n) => !Number.isNaN(n));
        const totalSize = sizes.reduce((a, b) => a + b, 0);

        const { stdout: createOut } = await this.exec(
          ['shell', 'pm', 'install-create', '-r', '-t', '-S', String(totalSize)],
          30000
        );
        const match = createOut.match(/\[(\d+)\]/);
        if (!match) throw new Error(`Session create failed: ${createOut}`);
        const sessionId = match[1];

        for (let i = 0; i < apks.length; i++) {
          await this.exec(
            ['shell', 'pm', 'install-write', '-S', String(sizes[i]), sessionId, `split_${i}.apk`, apks[i]],
            120000
          );
        }
        const { stdout, stderr } = await this.exec(['shell', 'pm', 'install-commit', sessionId], 180000);
        const combined = `${stdout}\n${stderr}`.trim();
        if (!/Success/i.test(combined)) {
          throw new Error(combined || 'Split APK installation failed');
        }
        return { output: combined };
      } finally {
        await this.exec(['shell', 'rm', '-rf', remoteDir], 15000).catch(() => {});
      }
    } finally {
      await this.exec(['shell', 'rm', '-f', remoteFile], 10000).catch(() => {});
    }
  }

  async launchApp(packageName) {
    if (!/^[a-zA-Z0-9._-]+$/.test(packageName)) {
      throw new Error('Invalid package name');
    }
    const status = await this.ensureConnected();
    if (!status.connected) {
      throw new Error('Android device not connected');
    }

    // Wake device & launch main launcher activity
    await this.exec(
      ['shell', 'monkey', '-p', packageName, '-c', 'android.intent.category.LAUNCHER', '1'],
      10000
    );
    return { launched: packageName };
  }

  async uninstallApp(packageName) {
    if (!/^[a-zA-Z0-9._-]+$/.test(packageName)) {
      throw new Error('Invalid package name');
    }
    const status = await this.ensureConnected();
    if (!status.connected) {
      throw new Error('Android device not connected');
    }

    const { stdout, stderr } = await this.exec(['uninstall', packageName], 30000);
    const combined = `${stdout}\n${stderr}`.trim();
    if (!/Success/i.test(combined)) {
      throw new Error(combined || 'Uninstall failed');
    }
    return { uninstalled: packageName };
  }

  async setOrientation(mode) {
    const status = await this.ensureConnected();
    if (!status.connected) {
      throw new Error('Android device not connected');
    }
    if (mode === 'portrait') {
      await this.exec(['shell', 'wm', 'size', '720x1280'], 5000);
      await this.exec(['shell', 'wm', 'density', '320'], 5000).catch(() => {});
    } else if (mode === 'landscape') {
      await this.exec(['shell', 'wm', 'size', '1280x720'], 5000);
      await this.exec(['shell', 'wm', 'density', '240'], 5000).catch(() => {});
    } else {
      await this.exec(['shell', 'wm', 'size', 'reset'], 5000);
      await this.exec(['shell', 'wm', 'density', 'reset'], 5000).catch(() => {});
    }
    await new Promise((r) => setTimeout(r, 350));
    const size = await this.refreshScreenSize();
    return { mode, screenSize: size };
  }

  capturePngBuffer() {
    return new Promise((resolve, reject) => {
      if (!this.deviceSerial) {
        return reject(new Error('No device connected'));
      }
      const proc = spawn(this.adbPath, ['-s', this.deviceSerial, 'exec-out', 'screencap', '-p']);
      const chunks = [];
      let errText = '';

      proc.stdout.on('data', (chunk) => chunks.push(chunk));
      proc.stderr.on('data', (chunk) => {
        errText += chunk.toString();
      });

      const timer = setTimeout(() => {
        proc.kill();
        reject(new Error('screencap timeout'));
      }, 6000);

      proc.on('close', (code) => {
        clearTimeout(timer);
        const buf = Buffer.concat(chunks);
        if (code === 0 && buf.length > 100 && buf[0] === 0x89 && buf[1] === 0x50) {
          resolve(buf);
        } else {
          reject(new Error(errText || `screencap failed (code ${code}, bytes ${buf.length})`));
        }
      });

      proc.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  spawnH264Stream(width, height, bitRate = 1500000) {
    if (!this.deviceSerial) {
      throw new Error('No device connected');
    }
    // Scale to max 800px on longer side for ultra-low-latency mobile streaming
    let targetW = width;
    let targetH = height;
    const maxDim = 800;
    if (Math.max(targetW, targetH) > maxDim) {
      const scale = maxDim / Math.max(targetW, targetH);
      targetW = Math.round((targetW * scale) / 16) * 16;
      targetH = Math.round((targetH * scale) / 16) * 16;
    } else {
      targetW = Math.round(targetW / 16) * 16;
      targetH = Math.round(targetH / 16) * 16;
    }

    const args = [
      '-s',
      this.deviceSerial,
      'exec-out',
      'screenrecord',
      '--output-format=h264',
      `--bit-rate=${bitRate}`,
      `--size=${targetW}x${targetH}`,
      '-',
    ];

    const proc = spawn(this.adbPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    return { proc, streamWidth: targetW, streamHeight: targetH };
  }

  getLocalAddresses() {
    const nets = os.networkInterfaces();
    const results = [];
    for (const [name, addrs] of Object.entries(nets)) {
      for (const addr of addrs || []) {
        if (addr.family === 'IPv4' && !addr.internal && !addr.address.startsWith('169.254.')) {
          results.push({ name, address: addr.address });
        }
      }
    }
    return results;
  }
}

module.exports = { AdbController };
