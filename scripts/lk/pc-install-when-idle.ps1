[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Installer,
    [ValidateRange(1, 86400)][int]$IdleSeconds = 600
)

$ErrorActionPreference = 'Stop'
$installerPath = (Get-Item -LiteralPath $Installer).FullName
Add-Type @"
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class LkLastInput {
    [StructLayout(LayoutKind.Sequential)]
    private struct LastInputInfo { public uint Size; public uint Tick; }
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool GetLastInputInfo(ref LastInputInfo info);
    public static uint IdleSeconds() {
        var info = new LastInputInfo { Size = 8 };
        if (!GetLastInputInfo(ref info)) throw new Win32Exception(Marshal.GetLastWin32Error());
        return unchecked((uint)Environment.TickCount - info.Tick) / 1000;
    }
}
"@
while ([LkLastInput]::IdleSeconds() -lt $IdleSeconds) { Start-Sleep -Seconds 60 }
& (Join-Path $PSScriptRoot 'pc-install.ps1') -Installer $installerPath
