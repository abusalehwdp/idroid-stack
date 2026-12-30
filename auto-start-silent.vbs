Set WshShell = CreateObject("WScript.Shell")
Set FSO = CreateObject("Scripting.FileSystemObject")

' 1. Start iDroidStack server silently in background (no window)
WshShell.CurrentDirectory = "C:\Users\DELL\Desktop\idroid-stack"
WshShell.Run "cmd /c node server\index.js", 0, False

' 2. Auto-start BlueStacks 5 silently and immediately hide it from PC screen & taskbar
bsPath = "C:\Program Files\BlueStacks_nxt\HD-Player.exe"
If FSO.FileExists(bsPath) Then
  WshShell.Run """" & bsPath & """ --instance Pie64", 7, False
  WshShell.Run "powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""C:\Users\DELL\Desktop\idroid-stack\hide-bluestacks.ps1""", 0, False
End If
