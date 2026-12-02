[CmdletBinding()]
param([Parameter(Mandatory)][string]$Installer)

$ErrorActionPreference = 'Stop'
$installerPath = (Get-Item -LiteralPath $Installer).FullName
if ([IO.Path]::GetExtension($installerPath) -ine '.exe') { throw 'Pass the downloaded LK Chats Windows installer (.exe).' }

$running = @(Get-Process -Name 'LK Chats' -ErrorAction SilentlyContinue)
$installedPath = $running | ForEach-Object { $_.Path } | Select-Object -First 1
if ($running.Count -gt 0) {
    $running | Stop-Process -Force
    $running | Wait-Process -Timeout 15 -ErrorAction SilentlyContinue
}

$install = Start-Process -FilePath $installerPath -ArgumentList '/S' -Wait -PassThru
if ($install.ExitCode -ne 0) { throw "LK Chats installation failed (exit $($install.ExitCode))." }

$appDir = Join-Path $env:APPDATA 'LK Chats'
$stateDir = Join-Path $appDir 'embedded-daemon'
$identityFile = Join-Path $stateDir 'machine.json'
$authFile = Join-Path $appDir 'embedded-daemon-auth.json'
function Set-PcName {
    $identity = Get-Content -LiteralPath $identityFile -Raw | ConvertFrom-Json
    if ($identity.name -cne 'pc') {
        $identity.name = 'pc'
        $encoding = New-Object System.Text.UTF8Encoding($false)
        [IO.File]::WriteAllText($identityFile, ($identity | ConvertTo-Json -Depth 8) + "`n", $encoding)
    }
}
if (Test-Path -LiteralPath $identityFile) { Set-PcName }

# The Squirrel/portable layouts are not installer targets. Recover the exact previous executable
# when available; otherwise find the per-user NSIS install or its Start Menu shortcut.
$candidates = @($installedPath, (Join-Path $env:LOCALAPPDATA 'Programs\lk-chats\LK Chats.exe'), (Join-Path $env:LOCALAPPDATA 'Programs\LK Chats\LK Chats.exe'))
$app = $candidates | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
if (-not $app) {
    $shortcut = Get-ChildItem -LiteralPath (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs') -Filter 'LK Chats.lnk' -Recurse | Select-Object -First 1
    if ($shortcut) { $app = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut.FullName).TargetPath }
}
if (-not $app -or -not (Test-Path -LiteralPath $app -PathType Leaf)) { throw 'The installed LK Chats executable could not be found.' }

function Wait-PcDaemon {
    $deadline = [DateTime]::UtcNow.AddSeconds(40)
    do {
        if (Test-Path -LiteralPath $authFile) {
            try {
                $auth = Get-Content -LiteralPath $authFile -Raw | ConvertFrom-Json
                $credential = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("$($auth.username):$($auth.password)"))
                $response = Invoke-RestMethod -Uri 'http://127.0.0.1:4097/v1/machine' -Headers @{ Authorization = "Basic $credential" } -TimeoutSec 2
                if ($response.machine.id) { return $response.machine }
            } catch { }
        }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $deadline)
    throw 'LK Chats did not start an authenticated daemon on 127.0.0.1:4097.'
}

$launchArgs = @('--remote-debugging-port=9471', '--remote-debugging-address=127.0.0.1')
Start-Process -FilePath $app -ArgumentList $launchArgs
$machine = Wait-PcDaemon
if ($machine.name -cne 'pc') {
    # On a fresh install the daemon creates its identity on first launch.
    $running = @(Get-Process -Name 'LK Chats')
    $running | Stop-Process -Force
    $running | Wait-Process -Timeout 15 -ErrorAction SilentlyContinue
    Set-PcName
    Start-Process -FilePath $app -ArgumentList $launchArgs
    $machine = Wait-PcDaemon
}
if ($machine.name -cne 'pc') { throw 'LK Chats daemon is online but did not retain the name pc.' }
Write-Output 'LK Chats is running. Verified pc on 127.0.0.1:4097/v1/machine.'
