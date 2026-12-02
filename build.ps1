$ErrorActionPreference = "Stop"

$root = $PSScriptRoot
$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) {
    throw "C# compiler not found at $csc"
}

$distDir = Join-Path $root "dist"
New-Item -ItemType Directory -Force -Path $distDir | Out-Null

# Remove legacy external DLLs and assets/ from dist/ so dist/ contains ONLY standalone MDev.exe
Get-ChildItem -Path $distDir -Force | Where-Object { $_.Name -ne "MDev.exe" } | Remove-Item -Recurse -Force

# 1. Generate custom app.ico if not present
$icoPath = Join-Path $root "assets\app.ico"
if (-not (Test-Path $icoPath)) {
    Add-Type -AssemblyName System.Drawing
    $bmp = New-Object System.Drawing.Bitmap(256, 256)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $g.Clear([System.Drawing.Color]::Transparent)

    $rect = New-Object System.Drawing.Rectangle(12, 12, 232, 232)
    $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        $rect,
        [System.Drawing.Color]::FromArgb(255, 37, 99, 235),
        [System.Drawing.Color]::FromArgb(255, 30, 41, 59),
        45.0
    )

    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = 52
    $path.AddArc($rect.X, $rect.Y, $d, $d, 180, 90)
    $path.AddArc($rect.Right - $d, $rect.Y, $d, $d, 270, 90)
    $path.AddArc($rect.Right - $d, $rect.Bottom - $d, $d, $d, 0, 90)
    $path.AddArc($rect.X, $rect.Bottom - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    $g.FillPath($brush, $path)

    $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(110, 147, 197, 253), 4)
    $g.DrawPath($pen, $path)

    $font = New-Object System.Drawing.Font("Segoe UI", 96, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
    $sf = New-Object System.Drawing.StringFormat
    $sf.Alignment = [System.Drawing.StringAlignment]::Center
    $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
    $textBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
    $g.DrawString("M↓", $font, $textBrush, [System.Drawing.RectangleF]$rect, $sf)

    $pngStream = New-Object System.IO.MemoryStream
    $bmp.Save($pngStream, [System.Drawing.Imaging.ImageFormat]::Png)
    $pngBytes = $pngStream.ToArray()

    $fs = [System.IO.File]::Create($icoPath)
    $bw = New-Object System.IO.BinaryWriter($fs)
    $bw.Write([UInt16]0)
    $bw.Write([UInt16]1)
    $bw.Write([UInt16]1)
    $bw.Write([Byte]0)
    $bw.Write([Byte]0)
    $bw.Write([Byte]0)
    $bw.Write([Byte]0)
    $bw.Write([UInt16]1)
    $bw.Write([UInt16]32)
    $bw.Write([UInt32]$pngBytes.Length)
    $bw.Write([UInt32]22)
    $bw.Write($pngBytes)
    $bw.Flush()
    $fs.Close()

    $g.Dispose()
    $bmp.Dispose()
    Write-Host "Generated icon: $icoPath"
}

# 2. Pack assets/ into temporary compressed archive for embedding
Add-Type -AssemblyName System.IO.Compression.FileSystem
$tempZip = Join-Path $root ".cache_assets_embed.zip"
if (Test-Path $tempZip) {
    Remove-Item -Force $tempZip
}
[System.IO.Compression.ZipFile]::CreateFromDirectory(
    (Join-Path $root "assets"),
    $tempZip,
    [System.IO.Compression.CompressionLevel]::Optimal,
    $false
)

try {
    # 3. Compile single standalone MDev.exe with all DLLs & assets embedded
    $exeOut = Join-Path $distDir "MDev.exe"
    $wvCore = Join-Path $root "lib\Microsoft.Web.WebView2.Core.dll"
    $wvWinForms = Join-Path $root "lib\Microsoft.Web.WebView2.WinForms.dll"
    $wvLoader = Join-Path $root "lib\WebView2Loader.dll"

    $srcFiles = @(
        (Join-Path $root "src\StandaloneBootstrap.cs"),
        (Join-Path $root "src\EncodingHelper.cs"),
        (Join-Path $root "src\MainForm.cs"),
        (Join-Path $root "src\Program.cs")
    )

    & $csc /nologo /target:winexe /platform:x64 /optimize+ `
        "/out:$exeOut" `
        "/win32icon:$icoPath" `
        /r:System.dll `
        /r:System.Core.dll `
        /r:System.Drawing.dll `
        /r:System.IO.Compression.dll `
        /r:System.Windows.Forms.dll `
        /r:System.Web.Extensions.dll `
        "/r:$wvCore" `
        "/r:$wvWinForms" `
        "/resource:$wvCore,MDev.Embedded.Microsoft.Web.WebView2.Core.dll" `
        "/resource:$wvWinForms,MDev.Embedded.Microsoft.Web.WebView2.WinForms.dll" `
        "/resource:$wvLoader,MDev.Embedded.WebView2Loader.dll" `
        "/resource:$tempZip,MDev.Embedded.assets.zip" `
        $srcFiles

    if ($LASTEXITCODE -ne 0) {
        throw "Compilation failed with exit code $LASTEXITCODE"
    }

    $sizeMb = [Math]::Round((Get-Item $exeOut).Length / 1MB, 2)
    Write-Host "Single-EXE Build succeeded: $exeOut ($sizeMb MB)"
}
finally {
    if (Test-Path $tempZip) {
        Remove-Item -Force $tempZip
    }
}
