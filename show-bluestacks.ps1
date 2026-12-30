Add-Type @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public class BsShowTool {
  public delegate bool EnumWindowsProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc f, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll", CharSet=CharSet.Auto)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  public static bool ShowMain() {
    bool shown = false;
    var procs = Process.GetProcessesByName("HD-Player");
    foreach (var pr in procs) {
      uint targetPid = (uint)pr.Id;
      EnumWindows((h, l) => {
        uint p; GetWindowThreadProcessId(h, out p);
        if (p == targetPid) {
          var sb = new StringBuilder(256);
          GetWindowText(h, sb, 256);
          string t = sb.ToString();
          if (t == "BlueStacks App Player" || (t.Contains("BlueStacks") && !t.Contains("Overlay"))) {
            ShowWindow(h, 9); // SW_RESTORE
            ShowWindow(h, 5); // SW_SHOW
            SetForegroundWindow(h);
            shown = true;
          }
        }
        return true;
      }, IntPtr.Zero);
    }
    return shown;
  }
}
"@

if (-not [BsShowTool]::ShowMain()) {
  $bs = "C:\Program Files\BlueStacks_nxt\HD-Player.exe"
  if (Test-Path $bs) {
    Start-Process -FilePath $bs -ArgumentList "--instance Pie64"
  }
}
