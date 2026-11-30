# iPhone 연결 점검: 서버 포트, 내부망 주소, 인증서 페이지, 방화벽, 네트워크 종류
. (Join-Path $PSScriptRoot 'common.ps1')
$cfgFile = Join-Path $AppData 'config\MOBILE_SETTINGS.json'
$port = 8443; $certPort = 8080
if (Test-Path $cfgFile) { $m = Get-Content $cfgFile -Raw -Encoding UTF8 | ConvertFrom-Json; $port = $m.httpsPort; $certPort = $m.certPort }
Title 'iPhone 연결 점검'
if (-not (Get-Process -Name 'ASTRA_JARVIS' -ErrorAction SilentlyContinue)) { Fail '자비스가 실행 중이 아닙니다 (START_JARVIS.bat 또는 START_MOBILE_SERVER.bat)'; exit 1 }
Ok '자비스 실행 중'
add-type @'
using System.Net; using System.Security.Cryptography.X509Certificates;
public class JarvisTrustAll : ICertificatePolicy { public bool CheckValidationResult(ServicePoint a, X509Certificate b, WebRequest c, int d) { return true; } }
'@
[System.Net.ServicePointManager]::CertificatePolicy = New-Object JarvisTrustAll
[System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12
try { $r = Invoke-RestMethod "https://127.0.0.1:$port/api/ping" -TimeoutSec 5; Ok "HTTPS 서버 응답: $($r.name) $($r.version) (포트 $port)" } catch { Fail "HTTPS 서버 응답 없음 (포트 $port): $_" }
try { $null = Invoke-WebRequest "http://127.0.0.1:$certPort/" -UseBasicParsing -TimeoutSec 5; Ok "인증서 안내 페이지 (포트 $certPort)" } catch { Fail "인증서 페이지 응답 없음 (포트 $certPort)" }
$ips = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notmatch '^(127|169\.254)\.' } | ForEach-Object IPAddress
foreach ($ip in $ips) { Say "  iPhone Safari 주소: https://${ip}:$port   (처음: http://${ip}:$certPort 에서 인증서 설치)" }
foreach ($p in Get-NetConnectionProfile -ErrorAction SilentlyContinue) {
  if ($p.NetworkCategory -eq 'Public') { Warn "네트워크 '$($p.Name)'가 '공용'입니다. iPhone이 연결되지 않으면 Windows 설정에서 '개인 네트워크'로 바꾸세요." } else { Ok "네트워크 '$($p.Name)': $($p.NetworkCategory)" }
}
$rules = Get-NetFirewallApplicationFilter -ErrorAction SilentlyContinue | Where-Object { $_.Program -like '*ASTRA_JARVIS*' } | Get-NetFirewallRule -ErrorAction SilentlyContinue
foreach ($r in $rules) {
  $msg = "방화벽 규칙: $($r.DisplayName) / $($r.Profile) / $($r.Action) / 사용=$($r.Enabled)"
  if ("$($r.Profile)" -match 'Public' -and $r.Action -eq 'Allow' -and "$($r.Enabled)" -eq 'True') { Warn "$msg  → 공용 네트워크 허용은 권장하지 않습니다" } else { Ok $msg }
}
if (-not $rules) { Warn '방화벽 규칙이 아직 없습니다. 자비스 첫 실행 때 뜨는 창에서 "개인 네트워크"만 허용하세요.' }
Say ''
Say '밖에서 쓰려면 Tailscale 같은 VPN을 PC와 iPhone에 설치하세요. 공유기 포트 포워딩(인터넷 공개)은 하지 마세요.'
