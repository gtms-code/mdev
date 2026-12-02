$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$root = Split-Path -Parent $PSScriptRoot
$tempDir = Join-Path $root ".cache_downloads"
New-Item -ItemType Directory -Force -Path $tempDir | Out-Null

$downloads = @(
    @{
        Url = "https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/1.0.2792.45"
        Out = Join-Path $tempDir "webview2.zip"
    },
    @{
        Url = "https://github.com/KaTeX/KaTeX/releases/download/v0.16.11/katex.zip"
        Out = Join-Path $tempDir "katex.zip"
    },
    @{
        Url = "https://cdn.jsdelivr.net/npm/markdown-it@14.1.0/dist/markdown-it.min.js"
        Out = Join-Path $tempDir "markdown-it.min.js"
    },
    @{
        Url = "https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/highlight.min.js"
        Out = Join-Path $tempDir "highlight.min.js"
    },
    @{
        Url = "https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/github.min.css"
        Out = Join-Path $tempDir "hljs-light.min.css"
    },
    @{
        Url = "https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/github-dark.min.css"
        Out = Join-Path $tempDir "hljs-dark.min.css"
    }
)

foreach ($item in $downloads) {
    if (-not (Test-Path $item.Out)) {
        Write-Host "Downloading $($item.Url) ..."
        Invoke-WebRequest -Uri $item.Url -OutFile $item.Out -UseBasicParsing
    } else {
        Write-Host "Already cached: $($item.Out)"
    }
}

Write-Host "All downloads finished successfully."
