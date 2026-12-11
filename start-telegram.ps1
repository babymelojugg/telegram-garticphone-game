param([ValidateSet('Cloudflare', 'Tuna')][string]$Tunnel = 'Cloudflare')

$ErrorActionPreference = 'Stop'
$gameNode = (Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $gameNode) {
    $gameInstalledNode = Join-Path $env:ProgramFiles 'nodejs\node.exe'
    if (Test-Path -LiteralPath $gameInstalledNode -PathType Leaf) { $gameNode = $gameInstalledNode }
}
if (-not $gameNode) { throw 'Node.js was not found. Install Node.js LTS with winget install --id OpenJS.NodeJS.LTS --exact, then try again.' }

$gameExecutable, $gamePackageId = if ($Tunnel -eq 'Tuna') { 'tuna.exe', 'yuccastream.tuna' }
else { 'cloudflared.exe', 'Cloudflare.cloudflared' }
$gameTunnel = (Get-Command $gameExecutable -ErrorAction SilentlyContinue).Source
if (-not $gameTunnel) {
    $gameTunnel = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links\$gameExecutable"
    if (-not (Test-Path -LiteralPath $gameTunnel)) {
        $gamePackages = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages'
        $gamePackage = Get-ChildItem -LiteralPath $gamePackages -Directory -Filter "${gamePackageId}_*" -ErrorAction SilentlyContinue |
            Select-Object -First 1
        if ($gamePackage) { $gameTunnel = Join-Path $gamePackage.FullName $gameExecutable }
        if (-not (Test-Path -LiteralPath $gameTunnel)) {
            throw "$gameExecutable was not found. Install it with winget install --id $gamePackageId --exact --source winget."
        }
    }
}

$gamePort = 3001
$gameOrigin = "http://127.0.0.1:$gamePort"
$gameProbe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $gamePort)
try { $gameProbe.Start() }
catch { throw "Port $gamePort is already in use. Close the previous Telegram game window." }
finally { $gameProbe.Stop() }

if ($Tunnel -eq 'Tuna') {
    Write-Host 'Step 1 of 2: sign in to Tuna. Choose 1 to log in through your browser.'
    Write-Host 'The Telegram bot token will be requested separately after Tuna sign-in.'
    & $gameTunnel login
    if ($LASTEXITCODE -ne 0) { throw 'Tuna login did not finish.' }
}

$gameSecureToken = Read-Host 'Step 2 of 2: paste your Telegram BotFather token (hidden)' -AsSecureString
$gameTokenPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($gameSecureToken)
try { $gameToken = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($gameTokenPointer).Trim() }
finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($gameTokenPointer)
    $gameSecureToken.Dispose()
}

$gameServer = $null
try {
    if ($gameToken -notmatch '^\d+:[A-Za-z0-9_-]+$') { throw 'The token format is invalid.' }
    try {
        $gameBot = Invoke-RestMethod -Uri ("https://api.telegram.org/bot" + $gameToken + "/getMe") -TimeoutSec 12
        if (-not $gameBot.ok -or -not $gameBot.result.username) { throw 'Invalid Bot API response.' }
    } catch {
        throw 'Telegram could not verify the token. Check the new token and the internet connection.'
    }
    $gameUsername = $gameBot.result.username
    $gameStart = [Diagnostics.ProcessStartInfo]::new()
    $gameStart.FileName = $gameNode
    $gameStart.Arguments = '"' + (Join-Path $PSScriptRoot 'server.mjs') + '"'
    $gameStart.UseShellExecute = $false
    $gameStart.EnvironmentVariables['PORT'] = [string]$gamePort
    $gameStart.EnvironmentVariables['BOT_TOKEN'] = $gameToken
    $gameStart.EnvironmentVariables['BOT_USERNAME'] = $gameUsername
    $gameStart.EnvironmentVariables['BOT_INLINE_ENABLED'] = ([bool]$gameBot.result.supports_inline_queries).ToString().ToLowerInvariant()
    try { $gameServer = [Diagnostics.Process]::Start($gameStart) }
    finally {
        $gameStart.EnvironmentVariables.Remove('BOT_TOKEN')
        $gameToken = $null
    }

    $gameReady = $false
    for ($gameAttempt = 0; $gameAttempt -lt 12; $gameAttempt++) {
        if ($gameServer.HasExited) { break }
        try {
            $gamePage = Invoke-WebRequest -Uri "$gameOrigin/" -UseBasicParsing -TimeoutSec 2
            if ($gamePage.Content -match 'name="game-mode" content="telegram"') {
                $gameReady = $true
                break
            }
        } catch { Start-Sleep -Milliseconds 250 }
    }
    if (-not $gameReady) { throw 'The local server did not start in Telegram mode.' }

    Write-Host "Telegram Mini App: https://t.me/${gameUsername}?startapp"
    Write-Host 'Players can also send /start to the bot in a private chat and tap the game button.'
    Write-Host 'Copy the public HTTPS URL printed below into Main Mini App in @BotFather.'
    Write-Host 'Keep this window open during the game. Ctrl+C stops the tunnel and the game.'
    if ($Tunnel -eq 'Tuna') { & $gameTunnel http $gamePort --inspect=false }
    else { & $gameTunnel tunnel --url $gameOrigin }
    if ($LASTEXITCODE -ne 0) { throw "The tunnel stopped with code $LASTEXITCODE." }
} finally {
    $gameToken = $null
    if ($gameServer) {
        if (-not $gameServer.HasExited) { $gameServer.Kill() }
        $gameServer.Dispose()
    }
}
