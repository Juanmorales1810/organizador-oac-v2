# Genera los BMP del instalador (24 bits, requisito de NSIS/WiX) desde banners.html con Edge.
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
$edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
$page = ([Uri]"$PSScriptRoot\banners.html").AbsoluteUri
$tmp = Join-Path $env:TEMP "oac-banners"
New-Item -ItemType Directory -Force $tmp | Out-Null
$sizes = [ordered]@{
    "nsis-sidebar" = 164, 314
    "nsis-header"  = 150, 57
    "wix-dialog"   = 493, 312
    "wix-banner"   = 493, 58
}
foreach ($name in $sizes.Keys) {
    $w, $h = $sizes[$name]
    $png = Join-Path $tmp "$name.png"
    Remove-Item $png -ErrorAction Ignore
    # Ventana grande y recorte: Edge impone un ancho minimo de ventana.
    Start-Process $edge -Wait -ArgumentList "--headless", "--disable-gpu", "--force-device-scale-factor=1", "--window-size=800,600", "--user-data-dir=`"$tmp\perfil`"", "--screenshot=`"$png`"", "$page#$name"
    $src = [Drawing.Bitmap]::new($png)
    $bmp = $src.Clone([Drawing.Rectangle]::new(0, 0, $w, $h), [Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $bmp.Save("$PSScriptRoot\$name.bmp", [Drawing.Imaging.ImageFormat]::Bmp)
    $bmp.Dispose(); $src.Dispose()
}
