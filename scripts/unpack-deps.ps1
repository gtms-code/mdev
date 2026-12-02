$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$root = Split-Path -Parent $PSScriptRoot
$tempDir = Join-Path $root ".cache_downloads"
$libDir = Join-Path $root "lib"
$vendorDir = Join-Path $root "assets\vendor"

New-Item -ItemType Directory -Force -Path $libDir | Out-Null
New-Item -ItemType Directory -Force -Path $vendorDir | Out-Null

# Unpack WebView2 DLLs
$wvExtract = Join-Path $tempDir "wv2_extracted"
if (Test-Path $wvExtract) { Remove-Item -Recurse -Force $wvExtract }
Expand-Archive -Path (Join-Path $tempDir "webview2.zip") -DestinationPath $wvExtract -Force

Copy-Item (Join-Path $wvExtract "lib\net462\Microsoft.Web.WebView2.Core.dll") $libDir -Force
Copy-Item (Join-Path $wvExtract "lib\net462\Microsoft.Web.WebView2.WinForms.dll") $libDir -Force
Copy-Item (Join-Path $wvExtract "lib\net462\Microsoft.Web.WebView2.Wpf.dll") $libDir -Force
Copy-Item (Join-Path $wvExtract "runtimes\win-x64\native\WebView2Loader.dll") $libDir -Force

# Unpack KaTeX
$katexExtract = Join-Path $tempDir "katex_extracted"
if (Test-Path $katexExtract) { Remove-Item -Recurse -Force $katexExtract }
Expand-Archive -Path (Join-Path $tempDir "katex.zip") -DestinationPath $katexExtract -Force

$katexDest = Join-Path $vendorDir "katex"
if (Test-Path $katexDest) { Remove-Item -Recurse -Force $katexDest }
New-Item -ItemType Directory -Force -Path $katexDest | Out-Null

Copy-Item (Join-Path $katexExtract "katex\katex.min.js") $katexDest -Force
Copy-Item (Join-Path $katexExtract "katex\katex.min.css") $katexDest -Force
Copy-Item (Join-Path $katexExtract "katex\fonts") (Join-Path $katexDest "fonts") -Recurse -Force

# Copy markdown-it & highlight.js
$mdDest = Join-Path $vendorDir "markdown-it"
New-Item -ItemType Directory -Force -Path $mdDest | Out-Null
Copy-Item (Join-Path $tempDir "markdown-it.min.js") $mdDest -Force

$hljsDest = Join-Path $vendorDir "highlightjs"
New-Item -ItemType Directory -Force -Path $hljsDest | Out-Null
Copy-Item (Join-Path $tempDir "highlight.min.js") $hljsDest -Force
Copy-Item (Join-Path $tempDir "hljs-light.min.css") $hljsDest -Force
Copy-Item (Join-Path $tempDir "hljs-dark.min.css") $hljsDest -Force

Write-Host "Unpacked all dependencies to lib/ and assets/vendor/."
