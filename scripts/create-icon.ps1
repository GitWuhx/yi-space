$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$project = Split-Path -Parent $PSScriptRoot
$assetDir = Join-Path $project 'assets'
$publicDir = Join-Path $project 'src/renderer/public'
New-Item -ItemType Directory -Force -Path $assetDir,$publicDir | Out-Null
$source = [System.Drawing.Image]::FromFile((Join-Path $assetDir 'logo-source.png'))
$rounded = New-Object System.Drawing.Bitmap(1024,1024)
try {
  # Bake the rounded silhouette into the image alpha, so Windows shortcuts,
  # the taskbar and the tray all use it without depending on CSS clipping.
  $canvas = [System.Drawing.Graphics]::FromImage($rounded)
  $shape = New-Object System.Drawing.Drawing2D.GraphicsPath
  $texture = New-Object System.Drawing.TextureBrush($source)
  try {
    $canvas.Clear([System.Drawing.Color]::Transparent)
    $canvas.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $canvas.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $texture.ScaleTransform((1024.0 / $source.Width),(1024.0 / $source.Height))
    $diameter = [single](1024 * 0.4)
    $far = [single](1024 - $diameter)
    $shape.AddArc(0,0,$diameter,$diameter,180,90)
    $shape.AddArc($far,0,$diameter,$diameter,270,90)
    $shape.AddArc($far,$far,$diameter,$diameter,0,90)
    $shape.AddArc(0,$far,$diameter,$diameter,90,90)
    $shape.CloseFigure()
    $canvas.FillPath($texture,$shape)
  } finally { $texture.Dispose(); $shape.Dispose(); $canvas.Dispose() }
  $frames = @(foreach ($size in @(16,24,32,48,64,128,256)) {
    $bitmap = New-Object System.Drawing.Bitmap($size,$size)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $memory = New-Object System.IO.MemoryStream
    $attributes = New-Object System.Drawing.Imaging.ImageAttributes
    try {
      $graphics.Clear([System.Drawing.Color]::Transparent)
      $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
      $attributes.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)
      $rectangle = New-Object System.Drawing.Rectangle(0,0,$size,$size)
      $graphics.DrawImage($rounded,$rectangle,0,0,1024,1024,[System.Drawing.GraphicsUnit]::Pixel,$attributes)
      $bitmap.Save($memory,[System.Drawing.Imaging.ImageFormat]::Png)
      $bytes = $memory.ToArray()
      if ($size -eq 256) {
        [System.IO.File]::WriteAllBytes((Join-Path $assetDir 'icon.png'),$bytes)
        [System.IO.File]::WriteAllBytes((Join-Path $publicDir 'icon.png'),$bytes)
      }
      [PSCustomObject]@{ Size = $size; Bytes = $bytes }
    } finally {
      $attributes.Dispose(); $memory.Dispose(); $graphics.Dispose(); $bitmap.Dispose()
    }
  })
} finally { $rounded.Dispose(); $source.Dispose() }
$file = [System.IO.File]::Create((Join-Path $assetDir 'icon.ico'))
$writer = New-Object System.IO.BinaryWriter($file)
try {
  $writer.Write([uint16]0); $writer.Write([uint16]1); $writer.Write([uint16]$frames.Count)
  $offset = 6 + 16 * $frames.Count
  foreach ($frame in $frames) {
    $dimension = if ($frame.Size -eq 256) { 0 } else { $frame.Size }
    $writer.Write([byte]$dimension); $writer.Write([byte]$dimension); $writer.Write([byte]0); $writer.Write([byte]0)
    $writer.Write([uint16]1); $writer.Write([uint16]32)
    $writer.Write([uint32]$frame.Bytes.Length); $writer.Write([uint32]$offset)
    $offset += $frame.Bytes.Length
  }
  foreach ($frame in $frames) { $writer.Write([byte[]]$frame.Bytes) }
} finally { $writer.Dispose() }
