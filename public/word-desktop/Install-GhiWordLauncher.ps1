$ErrorActionPreference = 'Stop'

$root = Join-Path $env:LOCALAPPDATA 'Grand Health Word'
$launcherRoot = Join-Path $env:LOCALAPPDATA 'Grand Health Word Launcher'
New-Item -ItemType Directory -Path $root -Force | Out-Null
New-Item -ItemType Directory -Path $launcherRoot -Force | Out-Null
foreach ($directory in @($root, $launcherRoot)) {
    if ((Get-Item -LiteralPath $directory).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'Choose local Grand Health Word folders on this Windows account.'
    }
}

$launcher = Join-Path $launcherRoot 'Open-GhiWord.ps1'
$script = @'
param([string]$Uri)
$ErrorActionPreference = 'Stop'

if ($args.Count -ne 0 -or $Uri -cnotmatch '\Aghi-word:open/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/?\z') { exit 2 }
$root = Join-Path $env:LOCALAPPDATA 'Grand Health Word'
$document = Join-Path $root ($Matches[1] + '.docx')
if (-not (Test-Path -LiteralPath $document -PathType Leaf)) { exit 3 }
if ((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 4 }
if ((Get-Item -LiteralPath $document).Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 4 }

$word = $null
foreach ($location in @(
    'Registry::HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\App Paths\WINWORD.EXE',
    'Registry::HKEY_LOCAL_MACHINE\Software\Microsoft\Windows\CurrentVersion\App Paths\WINWORD.EXE',
    'Registry::HKEY_LOCAL_MACHINE\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\WINWORD.EXE'
)) {
    $registered = Get-Item -LiteralPath $location -ErrorAction SilentlyContinue
    if ($registered) {
        $word = $registered.GetValue('')
        if ($word -and (Test-Path -LiteralPath $word -PathType Leaf)) { break }
    }
}
if (-not $word -or -not (Test-Path -LiteralPath $word -PathType Leaf)) { exit 5 }
Start-Process -FilePath $word -ArgumentList ('"' + $document + '"')
'@
Set-Content -LiteralPath $launcher -Value $script -Encoding UTF8
Set-Content -LiteralPath (Join-Path $root 'ghi-word-folder.txt') -Value 'GrandHealthWord/v1' -Encoding ASCII

$protocol = 'HKCU:\Software\Classes\ghi-word'
New-Item -Path $protocol -Force | Out-Null
Set-Item -Path $protocol -Value 'URL:Grand Health Word Launcher'
New-ItemProperty -Path $protocol -Name 'URL Protocol' -Value '' -Force | Out-Null
foreach ($key in @('shell', 'shell\open', 'shell\open\command')) {
    New-Item -Path (Join-Path $protocol $key) -Force | Out-Null
}
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
Set-Item -Path (Join-Path $protocol 'shell\open\command') -Value ('"{0}" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "{1}" "%1"' -f $powershell, $launcher)

Write-Host 'Grand Health Word is ready. In the dashboard, select the folder that opens now.'
Start-Process -FilePath explorer.exe -ArgumentList ('"' + $root + '"')
