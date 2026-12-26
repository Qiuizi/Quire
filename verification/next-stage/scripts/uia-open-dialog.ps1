param(
  [Parameter(Mandatory = $true)][string]$Path,
  [int]$TimeoutSec = 20,
  [switch]$CloseAll
)
# Native Windows file dialog automation for Q02 regression: targets ONLY the modal #32770 dialog owned by quire.exe.
# UI Automation is used to locate controls; the standard dialog's Edit/Button are driven with targeted Win32 messages (no global keyboard/mouse injection).
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
if (-not ("Win32Dlg" -as [type])) {
Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices; using System.Collections.Generic;
public class Win32Dlg {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, string l);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  public static List<string> Dialogs(uint wantedPid) {
    var r = new List<string>();
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid == wantedPid && IsWindowVisible(h)) {
        var t = new StringBuilder(256); GetWindowText(h, t, 256);
        var c = new StringBuilder(256); GetClassName(h, c, 256);
        if (c.ToString() == "#32770") r.Add(h.ToInt64() + "|" + t);
      }
      return true;
    }, IntPtr.Zero);
    return r;
  }
}
'@
}
$proc = Get-Process quire -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $proc) { throw "No quire process" }
$deadline = (Get-Date).AddSeconds($TimeoutSec)
do {
  $dialogs = [Win32Dlg]::Dialogs([uint32]$proc.Id)
  if ($dialogs.Count -gt 0) { break }
  Start-Sleep -Milliseconds 200
} while ((Get-Date) -lt $deadline)
if ($dialogs.Count -eq 0) { throw "Native file dialog (#32770) owned by quire.exe not found within $TimeoutSec s" }
Write-Output ("native dialogs found: " + $dialogs.Count + " -> " + (($dialogs | ForEach-Object { ($_ -split '\|')[0] + ':' + ($_ -split '\|')[1] }) -join ', '))
$handles = @($dialogs | ForEach-Object { [IntPtr][int64](($_ -split '\|')[0]) })
if ($CloseAll) {
  foreach ($h in $handles) { [void][Win32Dlg]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }
  Write-Output "posted WM_CLOSE to $($handles.Count) native dialog(s)"
  exit 0
}
# Keep the first dialog, close duplicates (e.g. repeated clicks)
for ($i = 1; $i -lt $handles.Count; $i++) { [void][Win32Dlg]::PostMessage($handles[$i], 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }
$dlg = [System.Windows.Automation.AutomationElement]::FromHandle($handles[0])
$all = $dlg.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$editHwnd = [IntPtr]::Zero; $openHwnd = [IntPtr]::Zero
foreach ($el in $all) {
  $c = $el.Current
  if ($c.AutomationId -eq "1148" -and $c.ClassName -eq "Edit") { $editHwnd = [IntPtr]$c.NativeWindowHandle }
  if ($c.AutomationId -eq "1" -and $c.ClassName -eq "Button") { $openHwnd = [IntPtr]$c.NativeWindowHandle }
}
if ($editHwnd -eq [IntPtr]::Zero) { throw "File name edit (AutomationId 1148) not found in native dialog" }
if ($openHwnd -eq [IntPtr]::Zero) { throw "Open button (AutomationId 1) not found in native dialog" }
[void][Win32Dlg]::SendMessage($editHwnd, 0x000C, [IntPtr]::Zero, $Path)   # WM_SETTEXT
$sb = New-Object System.Text.StringBuilder 1024
[void][Win32Dlg]::SendMessage($editHwnd, 0x000D, [IntPtr]1024, [IntPtr]::Zero)  # placeholder not used
Write-Output ("filename field HWND=" + $editHwnd + " set to: " + $Path)
Start-Sleep -Milliseconds 250
[void][Win32Dlg]::SendMessage($openHwnd, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)  # BM_CLICK
Write-Output ("clicked native Open button HWND=" + $openHwnd + " for dialog HWND=" + $handles[0])