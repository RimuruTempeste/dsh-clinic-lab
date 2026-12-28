param([string]$Action = 'list', [string]$Hwnd = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

if ($Action -eq 'list') {
  $code = @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class ClinicTargetWindows {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  public static List<string[]> List() {
    var result = new List<string[]>();
    EnumWindows((h, p) => {
      try {
        int len = GetWindowTextLength(h);
        if (len <= 0) return true;
        bool visible = IsWindowVisible(h);
        bool minimized = IsIconic(h);
        if (!visible && !minimized) return true;
        var title = new StringBuilder(len + 1);
        GetWindowText(h, title, title.Capacity);
        uint pid = 0;
        GetWindowThreadProcessId(h, out pid);
        RECT r;
        GetWindowRect(h, out r);
        result.Add(new string[] {
          h.ToInt64().ToString(), pid.ToString(), title.ToString(),
          (r.R - r.L).ToString(), (r.B - r.T).ToString(),
          visible ? "1" : "0", minimized ? "1" : "0"
        });
      } catch {}
      return true;
    }, IntPtr.Zero);
    return result;
  }
}
"@
  Add-Type -TypeDefinition $code
  $rows = @()
  foreach ($row in [ClinicTargetWindows]::List()) {
    $procId = [int]$row[1]
    $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
    $title = $row[2]
    $exe = ''
    $name = ''
    if ($proc) {
      $name = $proc.ProcessName
      try { $exe = $proc.Path } catch {}
    }
    $rows += [pscustomobject]@{
      hwnd = $row[0]
      pid = $procId
      title = $title
      app = $name
      exe = $exe
      width = [int]$row[3]
      height = [int]$row[4]
      visible = ($row[5] -eq '1')
      minimized = ($row[6] -eq '1')
    }
  }
  $json = ConvertTo-Json -InputObject @($rows) -Compress -Depth 4
  if (-not $json) { $json = '[]' }
  [Console]::Out.Write($json)
  exit 0
}

if ($Action -in @('restore', 'foreground', 'prepare')) {
  if (-not $Hwnd) { throw 'missing hwnd' }
  $code = @"
using System;
using System.Runtime.InteropServices;
public static class ClinicTargetControl {
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  public static int[] Rect(IntPtr h) {
    RECT r; GetWindowRect(h, out r); return new int[] { r.L, r.T, r.R - r.L, r.B - r.T };
  }
  public static uint Pid(IntPtr h) { uint pid; GetWindowThreadProcessId(h, out pid); return pid; }
}
"@
  Add-Type -TypeDefinition $code
  $h = [IntPtr][Int64]$Hwnd
  $procId = [ClinicTargetControl]::Pid($h)
  if ([ClinicTargetControl]::IsIconic($h)) { [ClinicTargetControl]::ShowWindow($h, 9) | Out-Null }
  if (-not [ClinicTargetControl]::IsWindowVisible($h)) { [ClinicTargetControl]::ShowWindow($h, 5) | Out-Null }
  [ClinicTargetControl]::BringWindowToTop($h) | Out-Null
  $front = [ClinicTargetControl]::SetForegroundWindow($h)
  if (-not $front) {
    try {
      $shell = New-Object -ComObject WScript.Shell
      $front = $shell.AppActivate($procId)
    } catch {}
  }
  $rect = [ClinicTargetControl]::Rect($h)
  $maximized = $false
  if ($Action -eq 'prepare') {
    if ($rect[2] -lt 1000 -or $rect[3] -lt 720) {
      [ClinicTargetControl]::ShowWindow($h, 3) | Out-Null
      Start-Sleep -Milliseconds 180
      $rect = [ClinicTargetControl]::Rect($h)
      $maximized = $true
    }
  }
  $visible = ((!([ClinicTargetControl]::IsIconic($h))) -and [ClinicTargetControl]::IsWindowVisible($h))
  $isForeground = ($front -eq $true) -or ([ClinicTargetControl]::GetForegroundWindow() -eq $h)
  $result = [pscustomobject]@{
    ok = ($visible -and (($Action -ne 'foreground') -or $isForeground))
    minimized = [ClinicTargetControl]::IsIconic($h)
    foreground = $isForeground
    maximized = $maximized
    width = [int]$rect[2]
    height = [int]$rect[3]
  }
  [Console]::Out.Write((ConvertTo-Json -InputObject $result -Compress -Depth 3))
  exit 0
}

throw 'unknown window action'
