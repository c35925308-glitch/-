# PowerShell 스크립트 점검: 문법 오류와 UTF-8 BOM (BOM이 없으면 Windows PowerShell 5.1에서 한국어가 깨짐)
$bad = 0
foreach ($f in Get-ChildItem (Join-Path $PSScriptRoot '*.ps1')) {
  $t = $null; $e = $null
  [void][System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$t, [ref]$e)
  if ($e.Count) {
    $bad++
    Write-Host "실패 $($f.Name)"
    foreach ($x in $e) { Write-Host ("  줄 {0}: {1}" -f $x.Extent.StartLineNumber, $x.Message) }
  } else { Write-Host "통과 $($f.Name)" }
  $bytes = [IO.File]::ReadAllBytes($f.FullName)
  if (-not ($bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)) { $bad++; Write-Host "  UTF-8 BOM 없음: $($f.Name)" }
}
Write-Host "PowerShell $($PSVersionTable.PSVersion) / 실패 $bad"
exit $bad
