# CipherChat

CipherChat is a self-hosted messaging app with end-to-end encrypted direct and
group chats, encrypted file sharing and chat exports, and WebRTC voice and video
calls. Accounts use a username and password. The relay stores queued ciphertext,
and Relay View shows senders when a message is delivered or expires.

## Set up CipherChat

Git is required for the clone. The setup script checks Node.js and npm. When they are missing, or when Node is not 22.13+ in the 22 line, 24.x, or 26+, it downloads the official Node.js 22 LTS build into your home folder and checks it against `SHASUMS256.txt` from nodejs.org. An existing suitable Node.js install is left as it is. The script then runs `npm ci --include=dev`, builds the web client, and starts the relay with `NODE_ENV=production`. Leave the window open while you use CipherChat, and press **Ctrl+C** to stop it. Running the script again skips the download, install, and build when they are already current.

CipherChat starts embedded PostgreSQL and runs migrations automatically. A separate PostgreSQL installation and Docker are unnecessary. The script uses `PORT` (default `3001`) and `PGPORT` (default `5499`). Set `CIPHERCHAT_NO_BROWSER=1` to skip opening a browser.

**macOS or Linux** (bash):

```sh
git clone https://github.com/ZeroTheGOAT/cipherchat.git && cd cipherchat && ./setup.sh
```

**Windows Command Prompt:**

```bat
git clone https://github.com/ZeroTheGOAT/cipherchat.git && cd cipherchat && setup.bat
```

**Windows PowerShell** (including Windows PowerShell 5.1):

```powershell
git clone https://github.com/ZeroTheGOAT/cipherchat.git; if ($?) { Set-Location cipherchat; .\setup.bat }
```

Open [http://127.0.0.1:3001](http://127.0.0.1:3001) if a browser does not open. If `curl` or `wget`, `tar`, or `gzip` is missing on macOS or Linux, the script names the package to install and stops. On Windows it also checks for the x64 Visual C++ runtime that the bundled PostgreSQL needs, and installs it with WinGet when that is available.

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
    if (Test-Path -LiteralPath 'cipherchat') {
        throw 'A cipherchat folder already exists here. Use the existing checkout instructions below or choose another folder.'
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

    git.exe clone https://github.com/ZeroTheGOAT/cipherchat.git
    if ($LASTEXITCODE -ne 0) { throw 'Could not clone CipherChat.' }
    Set-Location -LiteralPath 'cipherchat' -ErrorAction Stop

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
