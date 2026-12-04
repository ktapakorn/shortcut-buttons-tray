$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

Add-Type @"
using System;
using System.Runtime.InteropServices;

public static class SendInputHelper {
  [DllImport("user32.dll", SetLastError = true)]
  public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint uCode, uint uMapType);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] public static extern IntPtr GetKeyboardLayout(uint thread);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern IntPtr LoadKeyboardLayout(string id, uint flags);
  [DllImport("user32.dll")] public static extern IntPtr ActivateKeyboardLayout(IntPtr hkl, uint flags);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
  public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")]
  public static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr value);
  [DllImport("user32.dll")]
  public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetDateFormat(uint locale, uint flags, IntPtr date, string format, System.Text.StringBuilder sb, int cch);

  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT { public uint type; public InputUnion u; }
  [StructLayout(LayoutKind.Explicit)]
  public struct InputUnion {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT {
    public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr extra;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT {
    public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr extra;
  }

  static bool IsMod(ushort vk) {
    return vk == 0x10 || vk == 0x11 || vk == 0x12 || vk == 0x5B || vk == 0x5C
      || (vk >= 0xA0 && vk <= 0xA5);
  }

  public static int DisplayYear() {
    var sb = new System.Text.StringBuilder(16);
    if (GetDateFormat(0x400, 0, IntPtr.Zero, "yyyy", sb, sb.Capacity) <= 0)
      throw new Exception("No display year");
    var western = new System.Text.StringBuilder();
    foreach (var ch in sb.ToString()) {
      if (ch >= '\u0E50' && ch <= '\u0E59') western.Append((char)('0' + (ch - '\u0E50')));
      else western.Append(ch);
    }
    int year;
    if (!int.TryParse(western.ToString(), out year)) throw new Exception("Bad display year");
    return year;
  }

  public static void Send(ushort[] vks, bool[] ups) {
    Send(vks, ups, true);
  }

  public static void Send(ushort[] vks, bool[] ups, bool ensureEnglish) {
    if (ensureEnglish) EnsureEnglish();
    int cb = Marshal.SizeOf(typeof(INPUT));
    bool altDown = false;
    for (int i = 0; i < vks.Length; i++) {
      INPUT[] one = new INPUT[1];
      one[0].type = 1;
      one[0].u.ki.wVk = vks[i];
      one[0].u.ki.wScan = (ushort)MapVirtualKey(vks[i], 0);
      uint flags = ups[i] ? 2u : 0u;
      if (vks[i] == 0x5B || vks[i] == 0x5C) flags |= 1;
      one[0].u.ki.dwFlags = flags;
      if (SendInput(1, one, cb) != 1) throw new Exception("SendInput failed at " + i);
      if (vks[i] == 0x12 || vks[i] == 0xA4) altDown = !ups[i];
      // ponytail: menu apps need a beat after Alt and after each Alt+letter
      if (!ups[i] && IsMod(vks[i])) System.Threading.Thread.Sleep(50);
      else if (altDown && ups[i] && !IsMod(vks[i])) System.Threading.Thread.Sleep(50);
    }
  }

  public static void ReleaseMods() {
    Send(new ushort[] { 0xA4, 0x12, 0x11, 0x10, 0x5B }, new bool[] { true, true, true, true, true });
  }

  public static void KeepTop(IntPtr hwnd) {
    if (hwnd == IntPtr.Zero) return;
    IntPtr current = GetWindowLongPtr(hwnd, -20);
    long next = current.ToInt64() | 0x00000008L | 0x08000000L | 0x00000080L;
    SetWindowLongPtr(hwnd, -20, new IntPtr(next));
    SetWindowPos(hwnd, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010 | 0x0020 | 0x0040);
  }

  public static void NoActivate(IntPtr hwnd) {
    KeepTop(hwnd);
  }

  public static void EnsureEnglish() {
    IntPtr hwnd = GetForegroundWindow();
    uint pid;
    uint tid = GetWindowThreadProcessId(hwnd, out pid);
    IntPtr current = GetKeyboardLayout(tid);
    if ((current.ToInt64() & 0xFFFF) == 0x0409) return;
    IntPtr en = LoadKeyboardLayout("00000409", 1);
    PostMessage(hwnd, 0x0050, IntPtr.Zero, en);
    uint self = GetCurrentThreadId();
    AttachThreadInput(self, tid, true);
    ActivateKeyboardLayout(en, 0);
    AttachThreadInput(self, tid, false);
    System.Threading.Thread.Sleep(120);
  }

  public static bool ForceForeground(IntPtr hwnd) {
    IntPtr fg = GetForegroundWindow();
    uint pid;
    uint fgTid = GetWindowThreadProcessId(fg, out pid);
    uint self = GetCurrentThreadId();
    uint target = GetWindowThreadProcessId(hwnd, out pid);
    AttachThreadInput(self, fgTid, true);
    AttachThreadInput(self, target, true);
    bool ok = SetForegroundWindow(hwnd);
    AttachThreadInput(self, fgTid, false);
    AttachThreadInput(self, target, false);
    return ok;
  }
}
"@

function Write-Reply($obj) {
  Write-Output ($obj | ConvertTo-Json -Compress)
}

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  $id = ''
  try {
    $msg = $line | ConvertFrom-Json
    $id = [string]$msg.id
    $cmd = [string]$msg.cmd
    if ($cmd -eq 'getfg') {
      Write-Reply @{ id = $id; ok = $true; hwnd = [int64][SendInputHelper]::GetForegroundWindow() }
      continue
    }
    if ($cmd -eq 'noactivate' -or $cmd -eq 'keeptop') {
      [SendInputHelper]::KeepTop([IntPtr][int64]$msg.hwnd)
      Write-Reply @{ id = $id; ok = $true }
      continue
    }
    if ($cmd -eq 'foreground') {
      $ok = [SendInputHelper]::ForceForeground([IntPtr][int64]$msg.hwnd)
      Write-Reply @{ id = $id; ok = $ok }
      continue
    }
    if ($cmd -eq 'ensureen') {
      [SendInputHelper]::EnsureEnglish()
      Write-Reply @{ id = $id; ok = $true }
      continue
    }
    if ($cmd -eq 'calendar') {
      try {
        Write-Reply @{ id = $id; ok = $true; year = [SendInputHelper]::DisplayYear() }
      } catch {
        Write-Reply @{ id = $id; ok = $false; error = [string]$_.Exception.Message }
      }
      continue
    }
    $events = @($msg.events)
    if ($events.Count -eq 0) { throw 'Empty event list' }
    $vks = [uint16[]]@($events | ForEach-Object { [uint16]$_.vk })
    $ups = [bool[]]@($events | ForEach-Object { [bool]$_.up })
    [SendInputHelper]::Send($vks, $ups, -not ($msg.raw -eq $true))
    Write-Reply @{ id = $id; ok = $true }
  } catch {
    try { [SendInputHelper]::ReleaseMods() } catch { }
    Write-Reply @{ id = $id; ok = $false; error = [string]$_.Exception.Message }
  }
}
