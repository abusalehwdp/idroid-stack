const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const multer = require('multer');
const WebSocket = require('ws');
const { AdbController } = require('./adb');
const { ScreenStreamer } = require('./stream');
const { AudioStreamer } = require('./audio');

const PORT = parseInt(process.env.PORT || '3000', 10);
const UPLOAD_DIR = path.join(__dirname, '..', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const adb = new AdbController();
const streamer = new ScreenStreamer(adb);
const audioStreamer = new AudioStreamer();

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(
  express.static(path.join(__dirname, '..', 'public'), {
    setHeaders: (res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    },
  })
);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}-${safeName}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 1024 * 1024 * 1024 }, // up to 1 GB APK/XAPK
  fileFilter: (_req, file, cb) => {
    const lower = file.originalname.toLowerCase();
    if (
      lower.endsWith('.apk') ||
      lower.endsWith('.xapk') ||
      lower.endsWith('.apks') ||
      lower.endsWith('.zip')
    ) {
      cb(null, true);
    } else {
      cb(new Error('Only .apk, .xapk, .apks, or .zip files are supported'));
    }
  },
});

// Health & device connection status
app.get('/api/status', async (_req, res) => {
  const status = await adb.ensureConnected();
  res.json({
    ok: true,
    ...status,
    streamMode: streamer.activeMode || streamer.mode,
  });
});

// Manually reconnect or switch ADB target (e.g. 127.0.0.1:5555)
app.post('/api/connect', async (req, res) => {
  if (req.body && typeof req.body.target === 'string' && req.body.target.trim()) {
    adb.target = req.body.target.trim();
  }
  const status = await adb.ensureConnected();
  res.json({ ok: status.connected, ...status });
});

// List installed user APKs
app.get('/api/apps', async (_req, res) => {
  try {
    const apps = await adb.listApps();
    res.json({ ok: true, apps });
  } catch (err) {
    res.status(503).json({ ok: false, error: err.message });
  }
});

// Upload & install APK right into the virtual Android
app.post('/api/install-apk', upload.single('apk'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ ok: false, error: 'No .apk file uploaded' });
  }

  const apkPath = req.file.path;
  try {
    const result = await adb.installApk(apkPath);
    const apps = await adb.listApps().catch(() => []);
    res.json({
      ok: true,
      fileName: req.file.originalname,
      message: `${req.file.originalname} installed successfully!`,
      details: result.output,
      apps,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  } finally {
    // Clean up temporary uploaded APK so disk doesn't fill up
    fs.unlink(apkPath, () => {});
  }
});

// Download APK directly on server from URL & install (no iPhone storage/upload needed)
app.post('/api/install-url', async (req, res) => {
  const { url } = req.body || {};
  if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
    return res.status(400).json({ ok: false, error: 'Valid http/https APK URL is required' });
  }
  const cleanName = (url.split('?')[0].split('/').pop() || 'remote.apk').replace(/[^a-zA-Z0-9._-]/g, '_');
  const fileName = /\.(apk|xapk|apks)$/i.test(cleanName) ? cleanName : `${cleanName}.apk`;
  const destPath = path.join(UPLOAD_DIR, `${Date.now()}-${fileName}`);
  try {
    const response = await fetch(url, { redirect: 'follow' });
    if (!response.ok) {
      throw new Error(`Download failed (HTTP ${response.status})`);
    }
    const arrayBuf = await response.arrayBuffer();
    fs.writeFileSync(destPath, Buffer.from(arrayBuf));
    const result = await adb.installApk(destPath);
    const apps = await adb.listApps().catch(() => []);
    res.json({
      ok: true,
      fileName,
      message: `${fileName} installed successfully!`,
      details: result.output,
      apps,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  } finally {
    fs.unlink(destPath, () => {});
  }
});

// Launch an installed Android app
app.post('/api/launch', async (req, res) => {
  const { packageName } = req.body || {};
  if (!packageName) {
    return res.status(400).json({ ok: false, error: 'packageName is required' });
  }
  try {
    const result = await adb.launchApp(packageName);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Uninstall an Android app
app.post('/api/uninstall', async (req, res) => {
  const { packageName } = req.body || {};
  if (!packageName) {
    return res.status(400).json({ ok: false, error: 'packageName is required' });
  }
  try {
    const result = await adb.uninstallApp(packageName);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Switch Android Portrait / Landscape resolution for iPhone fit
app.post('/api/orientation', async (req, res) => {
  const mode = (req.body && req.body.mode) || 'portrait';
  if (!['portrait', 'landscape', 'reset'].includes(mode)) {
    return res.status(400).json({ ok: false, error: 'mode must be portrait, landscape, or reset' });
  }
  try {
    const result = await adb.setOrientation(mode);
    // Restart active stream so new resolution takes effect cleanly
    if (streamer.clients.size > 0) {
      streamer.stop();
      streamer.start();
    }
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Error handler for multer / JSON errors
app.use((err, _req, res, _next) => {
  res.status(400).json({ ok: false, error: err.message || 'Request failed' });
});

const server = http.createServer(app);
const wss = new WebSocket.Server({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pref = url.searchParams.get('mode') || 'auto';
  streamer.addClient(ws, pref);

  ws.on('message', async (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      switch (msg.type) {
        case 'touch':
          // Real-time <10ms scrcpy touch (down / move / up)
          streamer.injectTouch(msg.action, msg.nx, msg.ny);
          break;
        case 'videoDim':
          if (streamer.scrcpy && msg.width > 0 && msg.height > 0) {
            streamer.scrcpy.updateVideoDimensions(msg.width, msg.height);
          }
          break;
        case 'tap':
          adb.tap(msg.x, msg.y);
          break;
        case 'swipe':
          adb.swipe(msg.x1, msg.y1, msg.x2, msg.y2, msg.duration || 220);
          break;
        case 'key':
          streamer.injectKey(msg.keyCode);
          break;
        case 'text':
          streamer.injectText(msg.text);
          break;
        case 'mode':
          streamer.setMode(msg.mode);
          break;
        case 'refreshSize':
          await adb.refreshScreenSize();
          streamer.broadcastJson({ type: 'meta', screenSize: adb.screenSize, connected: true });
          break;
        case 'audio':
          if (msg.enabled) audioStreamer.subscribe(ws);
          else audioStreamer.unsubscribe(ws);
          break;
        default:
          break;
      }
    } catch (_) {}
  });

  ws.on('close', () => {
    streamer.removeClient(ws);
    audioStreamer.unsubscribe(ws);
  });
});

server.listen(PORT, '0.0.0.0', async () => {
  const status = await adb.ensureConnected();
  const addrs = adb.getLocalAddresses();

  console.log('\n================================================');
  console.log('  iDroidStack — Android Engine Server Running');
  console.log('================================================');
  console.log(`  Local URL : http://localhost:${PORT}`);
  for (const a of addrs) {
    console.log(`  iPhone LAN: http://${a.address}:${PORT}  (${a.name})`);
  }
  console.log(`  ADB Binary: ${adb.adbPath}`);
  console.log(
    `  Android   : ${status.connected ? `CONNECTED (${status.serial} - ${status.screenSize.width}x${status.screenSize.height})` : 'WAITING FOR ANDROID (Enable ADB in BlueStacks / start Redroid)'}`
  );
  console.log('================================================\n');
});
