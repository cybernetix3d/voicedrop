$ProjectRoot = Split-Path -Parent $PSScriptRoot
$ElectronExe = Join-Path $ProjectRoot "node_modules\electron\dist\electron.exe"
$IconPath = Join-Path $ProjectRoot "assets\icon.ico"
$DesktopPath = [Environment]::GetFolderPath('Desktop')
$ShortcutPath = Join-Path $DesktopPath "VoiceDrop.lnk"

if (-not (Test-Path $ElectronExe)) {
  Write-Error "Electron executable not found at $ElectronExe. Run npm install first."
  exit 1
}

$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut($ShortcutPath)
$Shortcut.TargetPath = $ElectronExe
$Shortcut.Arguments = "`"$ProjectRoot`""
$Shortcut.WorkingDirectory = $ProjectRoot
if (Test-Path $IconPath) {
  $Shortcut.IconLocation = $IconPath
}
$Shortcut.Description = "Drop WhatsApp voice notes to transcribe with AssemblyAI"
$Shortcut.Save()

Write-Output "Created Desktop shortcut: $ShortcutPath"
