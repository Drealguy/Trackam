# Runs Trackam in the background on Windows. It doesn't need admin access.
#   npm run background -- install   Start when you sign in to Windows, and start now
#   npm run background -- status    Show whether it's running
#   npm run background -- stop      Stop it until you start it or sign in again
#   npm run background -- start     Start it now
#   npm run background -- remove    Stop it and don't start when you sign in
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('install', 'status', 'stop', 'start', 'remove', 'run')]
  [string]$Action
)

$ErrorActionPreference = 'Stop'
$RetrySeconds = 30

$Root = Split-Path -Parent $PSScriptRoot
$Entry = Join-Path $Root 'dist\index.js'
$Logs = Join-Path $Root 'logs'
$Launcher = Join-Path $PSScriptRoot 'run-hidden.vbs'
$Wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$Shortcut = Join-Path ([Environment]::GetFolderPath('Startup')) 'Trackam.lnk'

function Find-Process([string[]]$Names, [string]$Pattern) {
  @(Get-CimInstance Win32_Process | Where-Object {
      $Names -contains $_.Name -and $_.CommandLine -match $Pattern
    })
}

# The hidden script that keeps the bot running.
function Find-Runner {
  Find-Process @('powershell.exe') ([regex]::Escape($PSCommandPath) + '"?\s+run\s*$')
}

function Find-Bot {
  Find-Process @('node.exe') ([regex]::Escape($Entry))
}

# A copy started with "npm run dev".
function Find-DevBot {
  Find-Process @('node.exe') 'tsx.*\ssrc[\\/]index\.ts'
}

function Start-Background {
  if (-not (Test-Path -LiteralPath $Entry)) { throw 'Run "npm run build" first.' }
  if (@(Find-Runner).Count -gt 0) {
    Write-Output 'Trackam is already running in the background.'
    return
  }
  Start-Process -FilePath $Wscript -ArgumentList "`"$Launcher`"" -WorkingDirectory $Root
  Write-Output 'Started Trackam in the background.'
}

function Stop-Background {
  # Stop the runner first, so it can't restart the bot.
  foreach ($process in @(Find-Runner) + @(Find-Bot)) {
    Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
  }
  Write-Output 'Stopped the background bot.'
}

function Show-Status {
  $bot = @(Find-Bot).Count -gt 0
  $runner = @(Find-Runner).Count -gt 0
  $dev = @(Find-DevBot).Count -gt 0
  Write-Output "Starts when you sign in: $(if (Test-Path -LiteralPath $Shortcut) { 'yes' } else { 'no' })"
  if ($bot) { Write-Output 'Background bot: running' }
  elseif ($runner -and $dev) { Write-Output 'Background bot: waiting for you to close "npm run dev"' }
  elseif ($runner) { Write-Output 'Background bot: starting or trying again. Check the logs folder if this continues.' }
  else { Write-Output 'Background bot: stopped' }
  if ($bot -and $dev) {
    Write-Output 'Warning: "npm run dev" is open too. Close it, because only one copy can run at a time.'
  }
}

function Invoke-Runner {
  # Only one runner can be active at a time.
  $mutex = New-Object System.Threading.Mutex($false, 'Local\TrackamBackground')
  try { $first = $mutex.WaitOne(0) }
  catch [System.Threading.AbandonedMutexException] { $first = $true }
  if (-not $first) { return }

  New-Item -ItemType Directory -Force -Path $Logs | Out-Null
  while ($true) {
    try {
      if (@(Find-DevBot).Count -eq 0 -and @(Find-Bot).Count -eq 0) {
        # Keep the previous run's logs, so its last error can still be checked.
        foreach ($name in 'bot', 'bot-error') {
          $log = Join-Path $Logs "$name.log"
          if (Test-Path -LiteralPath $log) {
            Move-Item -LiteralPath $log -Destination (Join-Path $Logs "$name.previous.log") -Force
          }
        }
        $bot = Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList "`"$Entry`"" `
          -WorkingDirectory $Root -NoNewWindow -PassThru `
          -RedirectStandardOutput (Join-Path $Logs 'bot.log') `
          -RedirectStandardError (Join-Path $Logs 'bot-error.log')
        $bot.WaitForExit()
      }
    }
    catch {
      $_.Exception.Message | Out-File -LiteralPath (Join-Path $Logs 'background-error.log') -Encoding utf8
    }
    Start-Sleep -Seconds $RetrySeconds
  }
}

switch ($Action) {
  'install' {
    if (-not (Test-Path -LiteralPath $Entry)) { throw 'Run "npm run build" first.' }
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($Shortcut)
    $link.TargetPath = $Wscript
    $link.Arguments = "`"$Launcher`""
    $link.WorkingDirectory = $Root
    $link.Description = 'Starts the Trackam Telegram bot'
    $link.Save()
    Write-Output 'Trackam will start when you sign in to Windows.'
    Start-Background
  }
  'start' { Start-Background }
  'stop' { Stop-Background }
  'status' { Show-Status }
  'remove' {
    if (Test-Path -LiteralPath $Shortcut) { Remove-Item -LiteralPath $Shortcut }
    Stop-Background
    Write-Output "Trackam won't start when you sign in."
  }
  'run' { Invoke-Runner }
}
