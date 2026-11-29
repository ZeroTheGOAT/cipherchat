# CipherChat

CipherChat is a self-hosted messaging app with end-to-end encrypted direct and
group chats, encrypted file sharing and chat exports, and WebRTC voice and video
calls. Accounts use a username and password. The relay stores queued ciphertext,
and Relay View shows senders when a message is delivered or expires.

## Set up CipherChat

Git is not required. Run one command in the folder where CipherChat should live. It creates `cipherchat`, or `cipherchat-2`, `cipherchat-3`, and so on when that name is already taken, prints the folder it used, and does not change an existing folder. It downloads Node.js 22 when the copy on PATH is missing or not 22.13+ in the 22 line, 24.x, or 26+, checking the file against `SHASUMS256.txt` from nodejs.org. A suitable Node.js install is left as it is. The script then runs `npm ci --include=dev`, builds the web client, and starts the relay with `NODE_ENV=production`.

Leave the window open while you use CipherChat, and press **Ctrl+C** to stop it. Running `setup.sh` or `setup.bat` again inside that folder skips the download, install, and build when they are already current. CipherChat starts embedded PostgreSQL and runs migrations automatically. A separate PostgreSQL installation and Docker are unnecessary. The script uses `PORT` (default `3001`) and `PGPORT` (default `5499`). Set `CIPHERCHAT_NO_BROWSER=1` to skip opening a browser.

**macOS or Linux** (bash, curl or wget):

```sh
bash -c 'set -euo pipefail; if command -v curl >/dev/null 2>&1; then curl -fsSL https://raw.githubusercontent.com/ZeroTheGOAT/cipherchat/main/install.sh; elif command -v wget >/dev/null 2>&1; then wget -qO- https://raw.githubusercontent.com/ZeroTheGOAT/cipherchat/main/install.sh; else echo "CipherChat: install curl or wget, then run this command again." >&2; exit 1; fi' | bash
```

**Windows** (PowerShell 5.1 or newer):

```powershell
irm https://raw.githubusercontent.com/ZeroTheGOAT/cipherchat/main/install.ps1 | iex
```

Open [http://127.0.0.1:3001](http://127.0.0.1:3001) if a browser does not open. On Linux the script installs missing download tools, CA certificates, and `libstdc++` when it can do so without asking for a password. When an administrator is required, it prints the exact `sudo` command and stops. On Windows it installs the x64 Visual C++ runtime quietly when PowerShell is already running as Administrator. Otherwise it prints the administrator command.

### If Git is already installed

These commands also create a new `cipherchat`, `cipherchat-2`, `cipherchat-3`, … folder in the current directory.

**macOS or Linux**

```sh
bash -c 'd=cipherchat; n=2; while [ -e "$d" ]; do d="cipherchat-$n"; n=$((n+1)); done; git clone https://github.com/ZeroTheGOAT/cipherchat.git "$d" && printf "CipherChat: installed in %s\n" "$PWD/$d" && cd "$d" && exec ./setup.sh'
```

**Windows PowerShell**

```powershell
$d='cipherchat'; $n=2; while (Test-Path -LiteralPath $d) { $d="cipherchat-$n"; $n++ }; git clone https://github.com/ZeroTheGOAT/cipherchat.git $d; if ($LASTEXITCODE -eq 0) { Write-Host "CipherChat: installed in $((Resolve-Path -LiteralPath $d).Path)"; Set-Location -LiteralPath $d; .\setup.bat }
```

## Manual setup

### Set up a new Windows laptop

On 64-bit Windows, open PowerShell in the folder where you want to put
CipherChat. The block below uses
[WinGet](https://learn.microsoft.com/en-us/windows/package-manager/winget/)
to install Git, x64 Node.js LTS with npm, and the Microsoft Visual C++ runtime
used by the bundled PostgreSQL. It skips tools that are already installed and
a compatible Visual C++ runtime. Windows may ask you to approve the installers.
If `winget` is missing, install or update
[App Installer](https://apps.microsoft.com/detail/9nblggh4nns1) and reopen
PowerShell first.

```powershell
& {
    $dest = 'cipherchat'
    $n = 2
    while (Test-Path -LiteralPath $dest) {
        $dest = "cipherchat-$n"
        $n++
        if ($n -gt 1000) { throw 'cipherchat through cipherchat-1000 already exist in this folder.' }
    }

    if (-not (Get-Command git.exe -ErrorAction SilentlyContinue)) {
        winget install --id Git.Git --exact --source winget --accept-package-agreements --accept-source-agreements
        if ($LASTEXITCODE -ne 0) { throw 'Git installation failed.' }
    }

    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue) -or
        -not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
        winget install --id OpenJS.NodeJS.LTS --exact --source winget --architecture x64 --installer-type wix --accept-package-agreements --accept-source-agreements
        if ($LASTEXITCODE -ne 0) { throw 'Node.js installation failed.' }
    }

    $vcRuntime = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64' -ErrorAction SilentlyContinue
    if ($vcRuntime.Installed -ne 1 -or [version]($vcRuntime.Version -replace '^v', '') -lt [version]'14.44.35230') {
        winget install --id 'Microsoft.VCRedist.2015+.x64' --exact --source winget --accept-package-agreements --accept-source-agreements
        if ($LASTEXITCODE -ne 0) { throw 'Visual C++ runtime installation failed.' }
    }

    $env:Path = @(
        $env:Path
        [Environment]::GetEnvironmentVariable('Path', 'Machine')
        [Environment]::GetEnvironmentVariable('Path', 'User')
    ) -join ';'

    if ((node.exe -p process.arch) -ne 'x64') {
        throw 'CipherChat on Windows requires x64 Node.js.'
    }

    git.exe clone https://github.com/ZeroTheGOAT/cipherchat.git $dest
    if ($LASTEXITCODE -ne 0) { throw 'Could not clone CipherChat.' }
    Write-Host "CipherChat: installed in $((Resolve-Path -LiteralPath $dest).Path)"
    Set-Location -LiteralPath $dest -ErrorAction Stop

    npm.cmd ci --include=dev
    if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
    npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'The client build failed.' }

    $previousNodeEnv = $env:NODE_ENV
    try {
        $env:NODE_ENV = 'production'
        npm.cmd run start --workspace @relayview/server
    } finally {
        $env:NODE_ENV = $previousNodeEnv
    }
}
```

Open [http://localhost:3001](http://localhost:3001) once the relay is listening.
Leave PowerShell open while using the app and press **Ctrl+C** to stop it.
CipherChat starts embedded PostgreSQL and runs migrations automatically. A
separate PostgreSQL installation and Docker are unnecessary.

### Run from an existing checkout

Use [Node.js](https://nodejs.org/en/download/) 22.13 or later in the 22.x line,
24.x, or 26+. On Windows, use the x64 build of Node.js and the
[x64 Visual C++ runtime](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist/).
Run the commands from the repository root.

**PowerShell**

```powershell
& {
    npm.cmd ci --include=dev
    if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
    npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'The client build failed.' }
    cmd.exe /d /c "set NODE_ENV=production&& npm.cmd run start --workspace @relayview/server"
}
```

**macOS or Linux**

```sh
npm ci --include=dev &&
  npm run build &&
  NODE_ENV=production npm run start --workspace @relayview/server
```

The relay serves the built web client and the API on
[http://localhost:3001](http://localhost:3001). For development with hot reload,
run `npm run dev` in a separate terminal and open
[http://localhost:5173](http://localhost:5173). In PowerShell, use `npm.cmd` if
your execution policy blocks `npm.ps1`.

## Storage and network access

| Setting | Default |
| --- | --- |
| `PORT` | `3001` for the app and relay API |
| `PGPORT` | `5499` for embedded PostgreSQL |
| `PG_DATA_DIR` | `server/.pg-data/` for persistent relay data |
| `QUEUE_TTL_HOURS` | `168` hours for queued messages |

The relay listens on all network interfaces. Use the localhost URL for local
testing. For access from another device, serve the app over HTTPS with a
reverse proxy that forwards Socket.IO WebSocket connections. The browser needs a
secure context for cryptographic operations and production session cookies.

The database holds accounts, queue metadata, and ciphertext. Browser IndexedDB
holds the account's identity keys and locally saved messages. Encrypted chat
exports require their recovery key and omit the browser's identity keys.
See the [direct-message protocol](docs/crypto-format.md) for the wire format
and security limitations.

## Verify the setup

Open the app in two browser profiles and create a separate account in each.
Use **Invite** or add the other account by its exact username. Compare the safety
code in both profiles, mark the contact verified, and send a message.

```sh
npm run typecheck
npm test
npx playwright install chromium
npm run test:e2e
```

The browser tests build the client and start a separate relay and database.

## Repository layout

| Directory | Contents |
| --- | --- |
| `client/` | React web app and Playwright tests |
| `server/` | Express relay, Socket.IO events, PostgreSQL migrations |
| `shared/` | Cryptography, message envelopes, and shared API types |
| `docs/` | Protocol documentation |
