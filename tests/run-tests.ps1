$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$binDir = Join-Path $PSScriptRoot "bin"
New-Item -ItemType Directory -Force -Path $binDir | Out-Null

$wvCore = Join-Path $root "lib\Microsoft.Web.WebView2.Core.dll"
$wvWinForms = Join-Path $root "lib\Microsoft.Web.WebView2.WinForms.dll"
$testExe = Join-Path $binDir "VerifyAll.exe"

& $csc /nologo /target:exe /platform:x64 `
    "/out:$testExe" `
    /r:System.dll `
    /r:System.Core.dll `
    /r:System.Drawing.dll `
    /r:System.IO.Compression.dll `
    /r:System.Windows.Forms.dll `
    /r:System.Web.Extensions.dll `
    "/r:$wvCore" `
    "/r:$wvWinForms" `
    (Join-Path $root "src\StandaloneBootstrap.cs") `
    (Join-Path $root "src\EncodingHelper.cs") `
    (Join-Path $root "src\MainForm.cs") `
    (Join-Path $PSScriptRoot "VerifyAll.cs")

if ($LASTEXITCODE -ne 0) {
    throw "Test compilation failed"
}

Copy-Item $wvCore $binDir -Force
Copy-Item $wvWinForms $binDir -Force
Copy-Item (Join-Path $root "lib\WebView2Loader.dll") $binDir -Force

& $testExe
exit $LASTEXITCODE
