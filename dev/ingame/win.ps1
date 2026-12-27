# Sees and controls the FiveM game window, and nothing else: every action first brings it to the front and
# refuses to go on if something else has the focus.
#   win.ps1 back                   (minimises it: it then draws fewer frames and leaves the machine alone)
#   win.ps1 shot -Out file.png
#   win.ps1 key -Keys ESC          (ESC, ENTER, F7, F8, Z, E, Q, DELETE, BACK, UP, or CTRL+Z)
#   win.ps1 click -X 0.5 -Y 0.5    (fractions of the inside of the window; -Right for the other button)
#   win.ps1 drag -X 0.5 -Y 0.5 -X2 0.6 -Y2 0.5
#   win.ps1 away -X 0.5 -Y 0.5 -Right -Hold 5000   (holds the button, takes the focus away with a blank window of
#                                                  its own, releases it there, gives the focus back)
param([Parameter(Mandatory, Position = 0)][ValidateSet('back', 'shot', 'key', 'click', 'drag', 'wheel', 'away')]$Do, [string]$Out, [string]$Keys, [double]$X, [double]$Y, [double]$X2, [double]$Y2, [switch]$Right, [switch]$Ctrl, [int]$Notches, [int]$Hold = 80)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class Win {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint type);
    [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, IntPtr extra);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, uint data, IntPtr extra);
}
'@
[void][Win]::SetProcessDPIAware()
$p = Get-Process | Where-Object { $_.ProcessName -like 'FiveM*GTAProcess' -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { throw 'the FiveM game window is not open' }
$h = $p.MainWindowHandle
# 7: minimised without taking the focus from what is in front
if ($Do -eq 'back') { [void][Win]::ShowWindow($h, 7); return }

function Press($vk, $up) {
    # 1 = extended key (arrows, Delete, PageUp/Down), 2 = key up
    $flags = 0
    if ($up) { $flags = 2 }
    if ($vk -ge 0x21 -and $vk -le 0x2E) { $flags = $flags -bor 1 }
    [Win]::keybd_event($vk, [byte][Win]::MapVirtualKey($vk, 0), $flags, [IntPtr]::Zero)
}

# a minimised window can still count as the one in front
if ([Win]::IsIconic($h)) { [void][Win]::ShowWindow($h, 9); Start-Sleep -Milliseconds 1500 }
if ([Win]::GetForegroundWindow() -ne $h) {
    # Windows only lets a background program change the focus right after a key press: tap Alt
    Press 0x12 $false; Press 0x12 $true
    [void][Win]::SetForegroundWindow($h)
    Start-Sleep -Milliseconds 700
}
if ([Win]::GetForegroundWindow() -ne $h) {
    # restoring a minimised window always brings it forward
    [void][Win]::ShowWindow($h, 6); [void][Win]::ShowWindow($h, 9)
    Start-Sleep -Milliseconds 1500
}
if ([Win]::GetForegroundWindow() -ne $h) { throw 'the FiveM window is not in front' }

switch ($Do) {
    'shot' {
        $r = New-Object Win+RECT
        [void][Win]::GetWindowRect($h, [ref]$r)
        $bmp = New-Object System.Drawing.Bitmap ($r.R - $r.L), ($r.B - $r.T)
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        if ($env:QCT_DARK) {
            # the screen is blacked out for the night, which a copy of the screen shows too: ask the window itself.
            # Now and then that gives a black frame: ask again until the picture below the title bar is not all black.
            foreach ($try in 1..40) {
                $dc = $g.GetHdc()
                $ok = [Win]::PrintWindow($h, $dc, 2)
                $g.ReleaseHdc($dc)
                $lit = $false
                for ($x = 40; $x -lt $bmp.Width - 40 -and -not $lit; $x += 97) {
                    for ($y = 60; $y -lt $bmp.Height - 40; $y += 71) {
                        $c = $bmp.GetPixel($x, $y)
                        if ($c.R + $c.G + $c.B -ge 15) { $lit = $true; break }
                    }
                }
                if ($ok -and $lit) { break }
                Start-Sleep -Milliseconds 100
            }
            if (-not ($ok -and $lit)) { throw 'the window gave only black pictures' }
            if ($try -gt 1) { "captured at try $try" }
        } else {
            $g.CopyFromScreen($r.L, $r.T, 0, 0, $bmp.Size)
        }
        $bmp.Save($Out)
        $g.Dispose(); $bmp.Dispose()
    }
    'key' {
        $map = @{ ESC = 0x1B; ENTER = 0x0D; CTRL = 0x11; F7 = 0x76; F8 = 0x77; Z = 0x5A; E = 0x45; Q = 0x51; DELETE = 0x2E; BACK = 0x08; UP = 0x26; F = 0x46; W = 0x57; G = 0x47; M = 0x4D; T = 0x54; R = 0x52; X = 0x58; Y = 0x59; H = 0x48; B = 0x42; '1' = 0x31; '2' = 0x32; '4' = 0x34; V = 0x56; I = 0x49; J = 0x4A; K = 0x4B; L = 0x4C }
        $codes = $Keys.ToUpper().Split('+') | ForEach-Object { if (-not $map.ContainsKey($_)) { throw "unknown key $_" }; [byte]$map[$_] }
        foreach ($c in $codes) { Press $c $false }
        Start-Sleep -Milliseconds $Hold
        [array]::Reverse($codes)
        foreach ($c in $codes) { Press $c $true }
    }
    'wheel' {
        # one notch at a time, up for a positive count
        $delta = if ($Notches -gt 0) { [uint32]120 } else { [uint32]4294967176 }
        foreach ($i in 1..[Math]::Abs($Notches)) {
            [Win]::mouse_event(0x0800, 0, 0, $delta, [IntPtr]::Zero)
            Start-Sleep -Milliseconds 80
        }
    }
    { $_ -in 'click', 'drag', 'away' } {
        $r = New-Object Win+RECT
        [void][Win]::GetClientRect($h, [ref]$r)
        $pt = New-Object Win+POINT
        [void][Win]::ClientToScreen($h, [ref]$pt)
        function Move-Pointer([double]$fx, [double]$fy) {
            if ($fx -lt 0 -or $fx -gt 1 -or $fy -lt 0 -or $fy -gt 1) { throw 'the point is outside the window' }
            [void][Win]::SetCursorPos($pt.X + [int]($fx * $r.R), $pt.Y + [int]($fy * $r.B))
            [Win]::mouse_event(1, 0, 0, 0, [IntPtr]::Zero)  # a move the game can see
        }
        $down, $up = if ($Right) { 8, 16 } else { 2, 4 }
        Move-Pointer $X $Y
        if ($Ctrl) { Press ([byte]0xA2) $false }
        Start-Sleep -Milliseconds 200
        [Win]::mouse_event($down, 0, 0, 0, [IntPtr]::Zero)
        Start-Sleep -Milliseconds 120
        if ($Do -eq 'click' -and $PSBoundParameters.ContainsKey('Hold')) { Start-Sleep -Milliseconds $Hold }
        if ($Do -eq 'away') {
            Start-Sleep -Milliseconds $Hold
            Add-Type -AssemblyName System.Windows.Forms
            $form = New-Object System.Windows.Forms.Form -Property @{ WindowState = 'Maximized'; TopMost = $true; Text = 'ConflictTool test: focus elsewhere' }
            try {
                $form.Show()
                Press 0x12 $false; Press 0x12 $true
                [void][Win]::SetForegroundWindow($form.Handle)
                foreach ($i in 1..10) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 100 }
                $lost = [Win]::GetForegroundWindow() -ne $h
                [Win]::mouse_event($up, 0, 0, 0, [IntPtr]::Zero)  # over the blank window: the game never sees it
                foreach ($i in 1..5) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 100 }
            } finally { $form.Close() }
            [void][Win]::SetForegroundWindow($h)
            if (-not $lost) { throw 'the focus stayed on the game' }
            return
        }
        if ($Do -eq 'drag') {
            foreach ($i in 1..10) {
                Move-Pointer ($X + ($X2 - $X) * $i / 10) ($Y + ($Y2 - $Y) * $i / 10)
                Start-Sleep -Milliseconds 40
            }
            Start-Sleep -Milliseconds 120
        }
        [Win]::mouse_event($up, 0, 0, 0, [IntPtr]::Zero)
        if ($Ctrl) { Start-Sleep -Milliseconds 80; Press ([byte]0xA2) $true }
    }
}
