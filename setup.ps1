# Install CipherChat's dependencies if needed, build the client, and start the
# relay. Safe to run again: a suitable x64 Node.js is left in place, and the
# download, npm ci, and production build are skipped when they are already current.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
} catch {}

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $root
Write-Host "CipherChat: setting up $root"

if (-not (Test-Path -LiteralPath (Join-Path $root 'package-lock.json'))) {
  throw 'package-lock.json is missing, so npm ci cannot run.'
}

function Get-PortNumber([string]$Value, [string]$Name, [int]$Fallback) {
  if ([string]::IsNullOrWhiteSpace($Value)) { return $Fallback }
  $parsed = 0
  if (-not [int]::TryParse($Value, [ref]$parsed) -or $parsed -lt 1 -or $parsed -gt 65535) {
    throw "CipherChat: $Name must be a number from 1 to 65535 (got '$Value')."
  }
  return $parsed
}

if ($env:PORT) { $port = Get-PortNumber $env:PORT 'PORT' 3001 } else { $port = 3001 }
if ($env:PGPORT) { $pg = Get-PortNumber $env:PGPORT 'PGPORT' 5499 } else { $pg = 5499 }

function Test-PortBusy([int]$Number) {
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $wait = $client.BeginConnect('127.0.0.1', $Number, $null, $null)
    $opened = $wait.AsyncWaitHandle.WaitOne(500, $false) -and $client.Connected
    return [bool]$opened
  } catch {
    return $false
  } finally {
    $client.Close()
  }
}

function Test-CipherChatUp([int]$Number) {
  try {
    $response = Invoke-WebRequest -Uri "http://127.0.0.1:$Number/" -UseBasicParsing -TimeoutSec 2
    return ($response.StatusCode -ge 200 -and $response.StatusCode -lt 300 -and $response.Content -like '*CipherChat*')
  } catch {
    return $false
  }
}

function Get-NodeVersionText([string]$Exe) {
  $raw = & $Exe -p "process.versions.node"
  if ($LASTEXITCODE -ne 0) { throw "node did not start: $Exe" }
  return $raw.Trim()
}

function Test-NodeSuitable([string]$Exe) {
  try {
    $raw = Get-NodeVersionText $Exe
  } catch {
    return $false
  }
  $parts = $raw.Split('.')
  if ($parts.Length -lt 2) { return $false }
  $major = [int]$parts[0]
  $minor = [int]$parts[1]
  if ($major -eq 22 -and $minor -ge 13) { return $true }
  if ($major -eq 24) { return $true }
  if ($major -ge 26) { return $true }
  return $false
}

function Test-NodeX64([string]$Exe) {
  $arch = & $Exe -p "process.arch"
  if ($LASTEXITCODE -ne 0) { return $false }
  return $arch.Trim() -eq 'x64'
}

function Get-NpmBesideNode([string]$Exe) {
  $dir = Split-Path -Parent $Exe
  $cmd = Join-Path $dir 'npm.cmd'
  if (Test-Path -LiteralPath $cmd) { return $cmd }
  $fallback = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if ($fallback) { return $fallback.Source }
  return $null
}

if (-not [Environment]::Is64BitOperatingSystem) {
  throw 'CipherChat on Windows requires a 64-bit operating system and x64 Node.js.'
}

$requirement = 'Node.js 22.13 or later in the 22 line, 24.x, or 26 or later, x64'
$node = $null
$existing = Get-Command node.exe -ErrorAction SilentlyContinue
if ($existing) {
  $existingOk = $false
  try {
    $existingOk = (Test-NodeSuitable $existing.Source) -and (Test-NodeX64 $existing.Source) -and (Get-NpmBesideNode $existing.Source)
  } catch {
    $existingOk = $false
  }
  if ($existingOk) {
    $node = $existing.Source
  } else {
    Write-Host "CipherChat: Node.js on PATH does not meet the requirement ($requirement). A private Node.js 22 will be used. The existing install is unchanged."
  }
} else {
  Write-Host 'CipherChat: Node.js was not found on PATH.'
}

$cache = Join-Path $env:LOCALAPPDATA 'CipherChat\node'
if (-not $node) {
  New-Item -ItemType Directory -Force -Path $cache | Out-Null
  $cached = Get-ChildItem -Path $cache -Filter node.exe -Recurse -ErrorAction SilentlyContinue | Where-Object {
    $_.FullName -match '\\node-v\d+\.\d+\.\d+-win-x64\\node\.exe$' -and (Test-NodeSuitable $_.FullName) -and (Test-NodeX64 $_.FullName)
  } | Sort-Object { try { [version](Get-NodeVersionText $_.FullName) } catch { [version]'0.0.0' } } -Descending | Select-Object -First 1
  if ($cached) { $node = $cached.FullName }
}

if (-not $node) {
  $base = 'https://nodejs.org/dist/latest-v22.x'
  $work = Join-Path $cache ('download-' + [guid]::NewGuid().ToString('n'))
  New-Item -ItemType Directory -Force -Path $work | Out-Null
  try {
    Write-Host 'CipherChat: downloading Node.js 22 for win-x64...'
    $sumsPath = Join-Path $work 'SHASUMS256.txt'
    Invoke-WebRequest -Uri "$base/SHASUMS256.txt" -OutFile $sumsPath -UseBasicParsing
    $lines = @(Get-Content -LiteralPath $sumsPath | Where-Object { $_ -match 'node-v\d+\.\d+\.\d+-win-x64\.zip$' })
    if ($lines.Count -ne 1) { throw 'Could not find a Node.js 22 archive for win-x64 in the published checksum list.' }
    $parts = $lines[0].Trim() -split '\s+', 2
    $expected = $parts[0].ToLower()
    $name = $parts[1].Trim()
    if ($name -notmatch '^node-v\d+\.\d+\.\d+-win-x64\.zip$') { throw 'The checksum list named an unexpected Node.js archive.' }
    if ($expected -notmatch '^[a-f0-9]{64}$') { throw 'The checksum list did not contain a SHA256 hash for the Node.js archive.' }
    $zip = Join-Path $work $name
    Invoke-WebRequest -Uri "$base/$name" -OutFile $zip -UseBasicParsing
    $actual = (Get-FileHash -Algorithm SHA256 -Path $zip).Hash.ToLower()
    if ($actual -ne $expected) { throw 'Node.js checksum did not match SHASUMS256.txt. The download was discarded.' }
    Expand-Archive -Path $zip -DestinationPath $work -Force
    $extracted = @(Get-ChildItem -Path $work -Directory | Where-Object { $_.Name -like 'node-v*-win-x64' }) | Select-Object -First 1
    if (-not $extracted) { throw 'The Node.js archive did not contain a node binary.' }
    $dest = Join-Path $cache $extracted.Name
    if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Recurse -Force }
    Move-Item -LiteralPath $extracted.FullName -Destination $dest
    $node = Join-Path $dest 'node.exe'
    & $node -e 'process.exit(0)'
    if ($LASTEXITCODE -ne 0) { throw 'The downloaded Node.js binary did not start.' }
    if (-not (Test-NodeX64 $node)) { throw 'CipherChat on Windows requires x64 Node.js.' }
    if (-not (Test-NodeSuitable $node)) { throw 'The downloaded Node.js is older than 22.13.' }
  } finally {
    if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
  }
}

if (-not (Test-NodeX64 $node)) {
  throw 'CipherChat on Windows requires x64 Node.js.'
}
$npm = Get-NpmBesideNode $node
if (-not $npm) { throw "npm was not found next to $node." }
$nodeDir = Split-Path -Parent $node
$npmDir = Split-Path -Parent $npm
$env:PATH = "$nodeDir;$npmDir;$env:PATH"
$version = & $node -v
Write-Host "CipherChat: using Node $version ($node)"

$url = "http://127.0.0.1:$port/"
if ((Test-PortBusy $port) -and (Test-CipherChatUp $port)) {
  Write-Host "CipherChat: already running at $url"
  Write-Host 'CipherChat: leave the existing window open. Press Ctrl+C there to stop.'
  if ($env:CIPHERCHAT_NO_BROWSER -ne '1') { Start-Process $url }
  exit 0
}

function Test-VcRedistReady {
  $vc = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64' -ErrorAction SilentlyContinue
  if (-not $vc -or $vc.Installed -ne 1 -or -not $vc.Version) { return $false }
  $parsed = $vc.Version -replace '^v', ''
  try {
    return ([version]$parsed -ge [version]'14.44.35230')
  } catch {
    return $false
  }
}

function Install-VcRedistQuiet {
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $isAdmin) { return $false }
  $exe = Join-Path $env:TEMP 'cipherchat-vc_redist.x64.exe'
  Write-Host 'CipherChat: installing the x64 Microsoft Visual C++ runtime. Embedded PostgreSQL needs it.'
  Invoke-WebRequest -Uri 'https://aka.ms/vs/17/release/vc_redist.x64.exe' -OutFile $exe -UseBasicParsing
  $proc = Start-Process -FilePath $exe -ArgumentList '/install', '/quiet', '/norestart' -Wait -PassThru
  $code = $proc.ExitCode
  if ($code -eq 0 -or $code -eq 1638 -or $code -eq 3010) { return (Test-VcRedistReady) }
  return $false
}

if (-not (Test-VcRedistReady)) {
  $installed = $false
  try { $installed = Install-VcRedistQuiet } catch { $installed = $false }
  if (-not $installed) {
    $winget = Get-Command winget.exe -ErrorAction SilentlyContinue
    if ($winget) {
      Write-Host 'CipherChat: installing the x64 Microsoft Visual C++ runtime with winget.'
      & winget.exe install --id 'Microsoft.VCRedist.2015+.x64' --exact --source winget --accept-package-agreements --accept-source-agreements --disable-interactivity
      if ($LASTEXITCODE -eq 0 -and (Test-VcRedistReady)) { $installed = $true }
    }
  }
  if (-not $installed) {
    throw @"
CipherChat: the x64 Microsoft Visual C++ runtime is missing or older than 14.44. Embedded PostgreSQL needs it, and installing it needs an administrator.
Open PowerShell as Administrator and run:
  irm https://raw.githubusercontent.com/ZeroTheGOAT/cipherchat/main/install.ps1 | iex
Or install the runtime quietly:
  Invoke-WebRequest -Uri https://aka.ms/vs/17/release/vc_redist.x64.exe -OutFile `$env:TEMP\vc_redist.x64.exe
  Start-Process `$env:TEMP\vc_redist.x64.exe -ArgumentList '/install','/quiet','/norestart' -Wait
"@
  }
}

if (Test-PortBusy $port) {
  throw "CipherChat: port $port is already in use by another program. Stop it, or run: set PORT=3002"
}
if (Test-PortBusy $pg) {
  Write-Host "CipherChat: port $pg is already accepting connections. The relay reuses it when it is a previous CipherChat database. If startup fails, stop that program or run: set PGPORT=5500"
}

function Test-NeedsInstall {
  $stamp = Join-Path $root 'node_modules\.package-lock.json'
  $tsx = Join-Path $root 'node_modules\tsx\dist\cli.mjs'
  $vite = (Test-Path (Join-Path $root 'node_modules\vite')) -or (Test-Path (Join-Path $root 'client\node_modules\vite'))
  $embedded = (Test-Path (Join-Path $root 'node_modules\embedded-postgres')) -or (Test-Path (Join-Path $root 'server\node_modules\embedded-postgres'))
  $argon = (Test-Path (Join-Path $root 'node_modules\argon2')) -or (Test-Path (Join-Path $root 'server\node_modules\argon2'))
  if (-not (Test-Path -LiteralPath $tsx) -or -not $vite -or -not $embedded -or -not $argon -or -not (Test-Path -LiteralPath $stamp)) { return $true }
  # npm writes this stamp without other platforms' optional packages, so it is
  # not a byte-for-byte copy of package-lock.json. A newer lockfile means reinstall.
  $stampTime = (Get-Item -LiteralPath $stamp).LastWriteTimeUtc
  foreach ($rel in @('package-lock.json', 'package.json', 'client\package.json', 'server\package.json', 'shared\package.json')) {
    $path = Join-Path $root $rel
    if ((Test-Path -LiteralPath $path) -and (Get-Item -LiteralPath $path).LastWriteTimeUtc -gt $stampTime) { return $true }
  }
  return $false
}

function Test-DistIsBuild([string]$Dist) {
  if (-not (Test-Path -LiteralPath $Dist)) { return $false }
  $html = Get-Content -LiteralPath $Dist -Raw
  return $html -like '*/assets/*'
}

function Test-NeedsBuild {
  $dist = Join-Path $root 'client\dist\index.html'
  if (-not (Test-DistIsBuild $dist)) { return $true }
  $distTime = (Get-Item -LiteralPath $dist).LastWriteTimeUtc
  foreach ($rel in @('package.json', 'package-lock.json', 'client\package.json', 'client\index.html', 'client\vite.config.ts', 'client\tsconfig.json', 'shared\package.json')) {
    $path = Join-Path $root $rel
    if ((Test-Path -LiteralPath $path) -and (Get-Item -LiteralPath $path).LastWriteTimeUtc -gt $distTime) { return $true }
  }
  foreach ($rel in @('client\src', 'shared\src')) {
    $path = Join-Path $root $rel
    if (-not (Test-Path -LiteralPath $path)) { continue }
    $newer = Get-ChildItem -LiteralPath $path -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTimeUtc -gt $distTime } | Select-Object -First 1
    if ($newer) { return $true }
  }
  return $false
}

function Clear-NpmProductionFlags {
  Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue
  Remove-Item Env:NPM_CONFIG_PRODUCTION -ErrorAction SilentlyContinue
  Remove-Item Env:npm_config_production -ErrorAction SilentlyContinue
}

$didInstall = $false
$didBuild = $false
if (Test-NeedsInstall) {
  Write-Host 'CipherChat: installing dependencies...'
  Clear-NpmProductionFlags
  & npm.cmd ci --include=dev
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  $didInstall = $true
}
if (Test-NeedsInstall) { throw 'dependencies are still incomplete after npm ci.' }
if (Test-NeedsBuild) {
  Write-Host 'CipherChat: building the app...'
  Clear-NpmProductionFlags
  & npm.cmd run build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  $didBuild = $true
}
if (-not $didInstall -and -not $didBuild) {
  Write-Host 'CipherChat: dependencies and build are up to date.'
}
$index = Join-Path $root 'client\dist\index.html'
if (-not (Test-DistIsBuild $index)) { throw 'the production build did not create client\dist\index.html.' }

if (Test-PortBusy $port) {
  throw "CipherChat: port $port is already in use by another program. Stop it, or run: set PORT=3002"
}

$env:NODE_ENV = 'production'
$env:PORT = "$port"
$env:PGPORT = "$pg"
if (-not $env:ComSpec) { $env:ComSpec = 'cmd.exe' }
$server = $null
try {
  # One argument string so Windows PowerShell 5.1 does not split the command on spaces.
  $server = Start-Process -FilePath $env:ComSpec -ArgumentList "/d /c `"set NODE_ENV=production&& npm.cmd run start --workspace @relayview/server`"" -WorkingDirectory $root -NoNewWindow -PassThru
  $ready = $false
  for ($i = 1; $i -le 180; $i++) {
    $server.Refresh()
    if ($server.HasExited) { throw 'the server exited before it was ready. The message above is the reason.' }
    if (Test-CipherChatUp $port) { $ready = $true; break }
    if ($i -eq 1 -or ($i % 15) -eq 0) { Write-Host "CipherChat: waiting for $url ..." }
    Start-Sleep -Seconds 1
  }
  if (-not $ready) { throw "the server did not respond on port $port within 3 minutes." }
  Write-Host "CipherChat: running at $url"
  Write-Host 'CipherChat: leave this window open. Press Ctrl+C to stop.'
  if ($env:CIPHERCHAT_NO_BROWSER -ne '1') { Start-Process $url }
  Wait-Process -Id $server.Id
} finally {
  if ($server) {
    try { $server.Refresh() } catch {}
    if ($server -and -not $server.HasExited) {
      & taskkill.exe /PID $server.Id /T /F >$null 2>&1
    }
  }
}
