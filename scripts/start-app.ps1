# Sobe a aplicação HCR completa: backend (porta 8000) + frontend Vite (porta 5173).
# Cada um numa janela própria para dar para ver logs e fechar separadamente.
#
# Uso:  powershell -ExecutionPolicy Bypass -File scripts\start-app.ps1
#    ou dê dois cliques em start-app.cmd

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot   # F:\teste

# 1) Mata Vite(s) antigos na porta 5173 — mesmo problema do backend:
#    processo zumbi ou duplicado servindo código velho.
$listeners = Get-NetTCPConnection -LocalPort 5173 -State Listen -ErrorAction SilentlyContinue
foreach ($conn in $listeners) {
    try {
        Stop-Process -Id $conn.OwningProcess -Force -ErrorAction Stop
        Write-Output "Porta 5173 liberada (PID $($conn.OwningProcess) finalizado)."
    } catch { Write-Output "Não foi possível matar PID $($conn.OwningProcess): $_" }
}
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
    Where-Object { $_.CommandLine -like '*vite*' } |
    ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
        Write-Output "Vite residual finalizado (PID $($_.ProcessId))."
    }

# 2) Backend — o script já limpa a porta 8000 e sobe com o Python do venv.
Start-Process powershell -ArgumentList @(
    '-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-File', (Join-Path $PSScriptRoot 'start-backend.ps1')
) -WorkingDirectory $root

# 3) Frontend — janela separada rodando o dev server do Vite.
Start-Process powershell -ArgumentList @(
    '-NoProfile', '-Command',
    "Set-Location '$root\app\frontend'; npx vite --port 5173 --strictPort --host; pause"
) -WorkingDirectory (Join-Path $root 'app\frontend')

Write-Output "App iniciado:"
Write-Output "  Backend  -> http://127.0.0.1:8000"
Write-Output "  Frontend -> http://localhost:5173"
