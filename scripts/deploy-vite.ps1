$ErrorActionPreference = 'Stop'
$frontend = Join-Path (Split-Path -Parent $PSScriptRoot) 'app\frontend'

Push-Location -LiteralPath $frontend
try {
    $lockHash = [Convert]::ToBase64String([Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes((Join-Path $frontend 'package-lock.json'))))
    $stamp = 'node_modules/.deploy-lock-hash'
    $installedHash = if (Test-Path -LiteralPath $stamp) { Get-Content -LiteralPath $stamp -Raw }
    if ($installedHash -ne $lockHash -or
        !(Test-Path -LiteralPath 'node_modules/.bin/tsc.cmd') -or
        !(Test-Path -LiteralPath 'node_modules/.bin/vite.cmd')) {
        $viteEntry = Join-Path $frontend 'node_modules\vite\bin\vite.js'
        $viteShim = Join-Path $frontend 'node_modules\.bin\'
        $localVite = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
            Where-Object { $_.CommandLine -like "*$viteEntry*" -or
                ($_.CommandLine -like "*$viteShim*" -and $_.CommandLine -like '*vite.js*') }
        if ($localVite) {
            throw 'Pare o Vite de desenvolvimento deste projeto (Ctrl+C) para atualizar as dependencias e execute o deploy novamente.'
        }

        & npm.cmd ci
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        Set-Content -LiteralPath $stamp -Value $lockHash -NoNewline -Encoding ascii
    }

    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}

& (Join-Path $PSScriptRoot 'start-backend.ps1')
exit $LASTEXITCODE
