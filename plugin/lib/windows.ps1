$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class ClinicWindows {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int idx);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int val, int size);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  public static string[] List() {
    var result = new List<string>();
    EnumWindows((h, p) => {
      try {
        if (!IsWindowVisible(h) || IsIconic(h)) return true;
        int len = GetWindowTextLength(h);
        if (len <= 0) return true;
        var title = new StringBuilder(len + 1);
        GetWindowText(h, title, title.Capacity);
        var cls = new StringBuilder(64);
        GetClassName(h, cls, cls.Capacity);
        string c = cls.ToString();
        if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd" || c == "Windows.UI.Core.CoreWindow") return true;
        int ex = GetWindowLong(h, -20);
        if ((ex & 0x80) != 0) return true;
        int cloaked = 0;
        try { DwmGetWindowAttribute(h, 14, out cloaked, 4); } catch {}
        if (cloaked != 0) return true;
        RECT r; GetWindowRect(h, out r);
        int w = r.R - r.L, hh = r.B - r.T;
        if (w < 120 || hh < 80) return true;
        uint pid; GetWindowThreadProcessId(h, out pid);
        result.Add(h.ToInt64() + "\t" + pid + "\t" + w + "\t" + hh + "\t" + title.ToString().Replace("\t", " ").Replace("\r", " ").Replace("\n", " "));
      } catch {}
      return true;
    }, IntPtr.Zero);
    return result.ToArray();
  }
}
"@
$procs = @{}
Get-Process | ForEach-Object { $procs[$_.Id] = $_ }
$rows = @()
foreach ($line in [ClinicWindows]::List()) {
  $p = $line.Split("`t", 5)
  $proc = $procs[[int]$p[1]]
  $app = if ($proc) { $proc.ProcessName } else { '' }
  $exe = ''
  if ($proc) { try { $exe = $proc.Path } catch {} }
  $rows += [pscustomobject]@{ hwnd = $p[0]; pid = [int]$p[1]; width = [int]$p[2]; height = [int]$p[3]; title = $p[4]; app = $app; exe = $exe }
}
ConvertTo-Json -InputObject $rows -Depth 3 -Compress
