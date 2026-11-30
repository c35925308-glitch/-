# 소스코드 + 데이터베이스 백업
. (Join-Path $PSScriptRoot 'common.ps1')
Title 'ASTRA JARVIS 백업'
Backup-Jarvis 'manual' | Out-Null
