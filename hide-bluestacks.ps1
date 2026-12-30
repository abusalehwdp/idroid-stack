Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinStealth {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@

# Wait for BlueStacks window to appear on fresh boot, then hide it completely from screen & taskbar.
# If BlueStacks is already running with MainWindowHandle == 0 for 8s, it is already hidden.
$noHandleTicks = 0
for ($i = 0; $i -lt 120; $i++) {
  $procs = Get-Process -Name "HD-Player" -ErrorAction SilentlyContinue
  $hidAny = $false
  foreach ($p in $procs) {
    if ($p.MainWindowHandle -ne 0) {
      [WinStealth]::ShowWindow($p.MainWindowHandle, 0) | Out-Null
      $hidAny = $true
    }
  }
  if ($hidAny) {
    Start-Sleep -Seconds 3
    foreach ($p in (Get-Process -Name "HD-Player" -ErrorAction SilentlyContinue)) {
      if ($p.MainWindowHandle -ne 0) {
        [WinStealth]::ShowWindow($p.MainWindowHandle, 0) | Out-Null
      }
    }
    break
  }
  if ($procs) {
    $noHandleTicks++
    if ($noHandleTicks -ge 16) { break } # Already hidden!
  }
  Start-Sleep -Milliseconds 500
}
