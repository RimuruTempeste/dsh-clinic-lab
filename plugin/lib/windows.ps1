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
  static string Clean(string s) { return s.Replace("\t", " ").Replace("\r", " ").Replace("\n", " "); }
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
        // Only resolve the few visible windows directly instead of enumerating every process.
        string app = "", exe = "";
        try {
          var proc = System.Diagnostics.Process.GetProcessById((int)pid);
          app = proc.ProcessName;
          try { exe = proc.MainModule.FileName ?? ""; } catch {}
          proc.Dispose();
        } catch {}
        result.Add(h.ToInt64() + "\t" + pid + "\t" + w + "\t" + hh + "\t" + Clean(app) + "\t" + Clean(exe) + "\t" + Clean(title.ToString()));
      } catch {}
      return true;
    }, IntPtr.Zero);
    return result.ToArray();
  }
}
"@
$rows = @()
foreach ($line in [ClinicWindows]::List()) {
  $p = $line.Split("`t", 7)
  $rows += [pscustomobject]@{ hwnd = $p[0]; pid = [int]$p[1]; width = [int]$p[2]; height = [int]$p[3]; app = $p[4]; exe = $p[5]; title = $p[6] }
}
ConvertTo-Json -InputObject $rows -Depth 3 -Compress
