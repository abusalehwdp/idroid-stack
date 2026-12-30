# iDroidStack — BlueStacks-Style Android Inside One iPhone App

Run and install any Android `.apk` right inside your own iPhone app (installed via **Sideloadly**) — with zero impact on your iPhone's storage, security, or iOS system.

---

## 1. Instant Live Test on Windows PC (BlueStacks 5 + iPhone)

### Step A: Enable ADB in BlueStacks 5
1. Open **BlueStacks 5** on your Windows PC.
2. Go to **Settings (⚙️) → Advanced**.
3. Turn **ON** `Android Debug Bridge (ADB)` and click **Save changes**.

### Step B: Start iDroidStack Server
Double-click `start-windows.bat` (or run in PowerShell):
```powershell
npm install
npm start
```
The terminal prints your **iPhone LAN URL**, for example:
```text
iPhone LAN: http://192.168.68.51:3000
```

### Step C: Open on Your iPhone (Same Wi-Fi)
1. Open `http://192.168.68.51:3000` in Safari (or inside your Sideloadly `iDroidStack` app).
2. You will see the live Android screen right inside the app!
3. Tap **Install APK**, pick any `.apk` from iPhone **Files / Downloads**, and it installs directly into Android!
4. Tap **My Apps** to launch or remove any installed APK.

> **Access from anywhere (4G/5G outside home Wi-Fi):**
> Run a free Cloudflare Quick Tunnel on your PC:
> ```powershell
> winget install Cloudflare.cloudflared
> cloudflared tunnel --url http://localhost:3000
> ```
> Copy the generated `https://xxxx.trycloudflare.com` URL and paste it into your iPhone app!

---

## 2. Build `iDroidStack.ipa` for Sideloadly (No Mac Needed!)

This repo includes a native SwiftUI iOS app (`ios/`) and a free **GitHub Actions** workflow (`.github/workflows/build-ipa.yml`).

1. Create a new repository on **GitHub** and push this project folder:
   ```powershell
   git init
   git add .
   git commit -m "Initial iDroidStack"
   git branch -M main
   git remote add origin https://github.com/<YOUR_USERNAME>/idroid-stack.git
   git push -u origin main
   ```
2. Open your GitHub repo → click the **Actions** tab → open **Build iDroidStack IPA (for Sideloadly)**.
3. Wait ~2–3 minutes for the green checkmark → download the **`iDroidStack-IPA`** artifact and unzip **`iDroidStack.ipa`**.
4. Open **Sideloadly** on Windows, connect your iPhone via USB, drag `iDroidStack.ipa` into Sideloadly, enter your Apple ID, and click **Start**.
5. On iPhone: **Settings → General → VPN & Device Management** → Trust your Apple ID → open **iDroidStack**, enter your server URL once, and enjoy!

---

## 3. Go 24/7 Live on a Cloud VPS (PC Off, Still Online!)

To keep your virtual Android live **24/7** even when your Windows PC is turned off, deploy `deploy/docker-compose.yml` on any Ubuntu Linux VPS (e.g., **Oracle Cloud Always Free ARM64** — 4 cores & 24GB RAM free, or Hetzner/DigitalOcean):

```bash
# 1. Install Docker + binder kernel modules (Ubuntu 22.04/24.04)
sudo apt update && sudo apt install -y docker.io docker-compose-v2 linux-modules-extra-$(uname -r)
sudo modprobe binder_linux devices="binder,hwbinder,vndbinder"

# 2. Clone your repo and start 24/7 Android + Backend
git clone https://github.com/<YOUR_USERNAME>/idroid-stack.git
cd idroid-stack/deploy
sudo docker compose up -d --build
```

Then enter `http://<YOUR_VPS_IP>:3000` (or your HTTPS domain) inside your **iDroidStack** iPhone app!
