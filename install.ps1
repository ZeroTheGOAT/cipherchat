# Download CipherChat into a new folder in the current directory and start it.
# The folder is cipherchat, or cipherchat-2, cipherchat-3, and so on.
# An existing folder is never reused, overwritten, or deleted.
# Runs under Windows PowerShell 5.1 when invoked with: irm <url> | iex
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
} catch {}

function New-CipherChatFolder([string]$Parent) {
  for ($n = 1; $n -le 1000; $n++) {
    if ($n -eq 1) { $name = 'cipherchat' } else { $name = "cipherchat-$n" }
    $path = Join-Path $Parent $name
    if (Test-Path -LiteralPath $path) { continue }
    try {
      New-Item -ItemType Directory -Path $path -ErrorAction Stop | Out-Null
      return (Resolve-Path -LiteralPath $path).Path
    } catch {
      # Another process created this name. Try the next one.
    }
  }
  throw 'CipherChat: cipherchat through cipherchat-1000 already exist in this folder.'
}

if ($env:CIPHERCHAT_REF) { $ref = $env:CIPHERCHAT_REF } else { $ref = 'main' }
if ($ref -notmatch '^[A-Za-z0-9._/-]+$' -or $ref -match '\.\.') {
  throw 'CipherChat: CIPHERCHAT_REF must be a branch or tag name.'
}

$parent = (Get-Location).Path
$work = Join-Path $env:TEMP ("cipherchat-install-" + [guid]::NewGuid().ToString('n'))
New-Item -ItemType Directory -Path $work | Out-Null
try {
  $zip = Join-Path $work 'cipherchat.zip'
  $url = "https://codeload.github.com/ZeroTheGOAT/cipherchat/zip/refs/heads/$ref"
  Write-Host "CipherChat: downloading $ref..."
  Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
  Expand-Archive -Path $zip -DestinationPath $work -Force
  $extracted = $null
  foreach ($dir in @(Get-ChildItem -LiteralPath $work -Directory)) {
    if (Test-Path -LiteralPath (Join-Path $dir.FullName 'setup.ps1')) {
      $extracted = $dir
      break
    }
  }
  if (-not $extracted) { throw 'CipherChat: the downloaded archive did not contain setup.ps1.' }
  $dest = New-CipherChatFolder $parent
  foreach ($item in @(Get-ChildItem -LiteralPath $extracted.FullName -Force)) {
    Move-Item -LiteralPath $item.FullName -Destination $dest
  }
} finally {
  if (Test-Path -LiteralPath $work) {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
  }
}

Write-Host "CipherChat: installed in $dest"
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $dest 'setup.ps1')
if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
