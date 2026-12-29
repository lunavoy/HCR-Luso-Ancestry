# Sobe o backend HTR garantindo UM ÚNICO processo na porta 8000.
# Mata qualquer uvicorn/python servindo app.main antes de iniciar —
# evita o clássico "código velho na porta" (WinError 10048 ou 404s fantasmas).
#
# Uso:  powershell -ExecutionPolicy Bypass -File scripts\start-backend.ps1
#    ou dê dois cliques em start-backend.cmd

$ErrorActionPreference = 'Stop'
$root   = Split-Path -Parent $PSScriptRoot   # F:\teste
$venvPy = Join-Path $root '.venv\Scripts\python.exe'
$backend = Join-Path $root 'app\backend'

if (-not (Test-Path $venvPy)) { throw "Python do venv não encontrado: $venvPy" }

# 1) Mata processos que ESTEJAM ouvindo na 8000 (o culpado real).
$listeners = Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction SilentlyContinue
foreach ($conn in $listeners) {
    $procId = $conn.OwningProcess
    try {
        Stop-Process -Id $procId -Force -ErrorAction Stop
        Write-Output "Porta 8000 liberada (PID $procId finalizado)."
    } catch { Write-Output "Não foi possível matar PID $procId : $_" }
}

# 2) Mata qualquer uvicorn/app.main remanescente (mesmo sem porta — zumbis).
try {
    Get-CimInstance Win32_Process -Filter "Name like 'python%'" -ErrorAction Stop |
        Where-Object { $_.CommandLine -like '*uvicorn*app.main*' -or $_.CommandLine -like '*app.main:app*' } |
        ForEach-Object {
            Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
            Write-Output "Processo uvicorn residual finalizado (PID $($_.ProcessId))."
        }
} catch {
    # CIM pode estar indisponível em sessões restritas. Não tente encerrar
    # processos Python por nome indiscriminadamente; o próprio Uvicorn
    # recusará iniciar se a porta 8000 ainda estiver ocupada.
    Write-Warning "Não foi possível consultar processos residuais via CIM: $_"
}

Start-Sleep -Milliseconds 800

# 3) Sobe o backend com o Python do venv (nunca o do sistema).
Set-Location $backend
Write-Output "Iniciando backend: $venvPy -m uvicorn app.main:app --port 8000"
& $venvPy -m uvicorn app.main:app --host 127.0.0.1 --port 8000
