# Long-lived capture + OCR worker. Reads one JSON request per stdin line and
# writes one JSON response per stdout line, so Node pays the PowerShell, C#
# compile and WinRT startup cost once instead of on every scan.
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
[System.Threading.Thread]::CurrentThread.CurrentCulture = [System.Globalization.CultureInfo]::InvariantCulture

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Web
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics, ContentType = WindowsRuntime]

Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;

public static class TftScreen {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT r);

  static Bitmap source;
  static string sourcePath;

  public static string WindowJson() {
    Process[] list = Process.GetProcessesByName("TFTClient-Win64-Shipping");
    try {
      if (list.Length == 0) return "{\"running\":false}";
      IntPtr hwnd = list[0].MainWindowHandle;
      RECT r;
      if (hwnd == IntPtr.Zero || !GetWindowRect(hwnd, out r)) return "{\"running\":true}";
      return String.Format("{{\"running\":true,\"bounds\":{{\"x\":{0},\"y\":{1},\"width\":{2},\"height\":{3}}}}}",
        r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top);
    } finally {
      foreach (Process p in list) p.Dispose();
    }
  }

  // Replays a saved frame instead of the screen (offline tests).
  public static void UseFile(string path) {
    if (path == sourcePath) return;
    if (source != null) source.Dispose();
    source = String.IsNullOrEmpty(path) ? null : new Bitmap(path);
    sourcePath = String.IsNullOrEmpty(path) ? null : path;
  }

  public static Bitmap Grab(int x, int y, int w, int h) {
    Bitmap bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb);
    using (Graphics g = Graphics.FromImage(bmp)) {
      if (source != null) {
        g.DrawImage(source, new Rectangle(0, 0, w, h), new Rectangle(x, y, w, h), GraphicsUnit.Pixel);
      } else {
        g.CopyFromScreen(x, y, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy);
      }
    }
    return bmp;
  }

  public static Bitmap Scale(Bitmap src, double scale) {
    if (scale == 1.0) return src;
    int w = (int)Math.Round(src.Width * scale);
    int h = (int)Math.Round(src.Height * scale);
    Bitmap bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb);
    using (Graphics g = Graphics.FromImage(bmp)) {
      g.InterpolationMode = InterpolationMode.HighQualityBicubic;
      g.DrawImage(src, 0, 0, w, h);
    }
    src.Dispose();
    return bmp;
  }

  public static byte[] Pixels(Bitmap bmp) {
    BitmapData data = bmp.LockBits(new Rectangle(0, 0, bmp.Width, bmp.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    try {
      byte[] bytes = new byte[data.Stride * bmp.Height];
      Marshal.Copy(data.Scan0, bytes, 0, bytes.Length);
      return bytes;
    } finally {
      bmp.UnlockBits(data);
    }
  }

  // Per rect: [dark navy fraction, purple dot fraction, bright fraction, mean R, mean G, mean B].
  public static string Probe(int[] rects) {
    StringBuilder sb = new StringBuilder("[");
    for (int i = 0; i + 3 < rects.Length; i += 4) {
      byte[] px;
      using (Bitmap bmp = Grab(rects[i], rects[i + 1], rects[i + 2], rects[i + 3])) px = Pixels(bmp);
      int n = px.Length / 4, navy = 0, dots = 0, bright = 0;
      long sr = 0, sg = 0, sbl = 0;
      for (int p = 0; p < px.Length; p += 4) {
        int b = px[p], g = px[p + 1], r = px[p + 2];
        sr += r; sg += g; sbl += b;
        if (b < 70 && r < 45 && g < 45 && b >= r + 6 && b >= g + 6) navy++;
        else if (b >= 70 && b > r + 15 && b > g + 30 && g < 110) dots++;
        else if (r > 170 && g > 170 && b > 170) bright++;
      }
      if (i > 0) sb.Append(',');
      sb.AppendFormat(CultureInfo.InvariantCulture, "[{0:0.####},{1:0.####},{2:0.####},{3:0.#},{4:0.#},{5:0.#}]",
        (double)navy / n, (double)dots / n, (double)bright / n, (double)sr / n, (double)sg / n, (double)sbl / n);
    }
    return sb.Append(']').ToString();
  }
}
"@

$asTaskOcr = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  } | Select-Object -First 1).MakeGenericMethod([Windows.Media.Ocr.OcrResult])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()

function JsonText([string]$value) {
  '"' + [System.Web.HttpUtility]::JavaScriptStringEncode($value) + '"'
}

function Read-Region($region) {
  $scale = if ($region.scale) { [double]$region.scale } else { 1.0 }
  $bmp = [TftScreen]::Scale([TftScreen]::Grab([int]$region.x, [int]$region.y, [int]$region.w, [int]$region.h), $scale)
  try {
    $buffer = [System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions]::AsBuffer([TftScreen]::Pixels($bmp))
    $soft = [Windows.Graphics.Imaging.SoftwareBitmap]::CreateCopyFromBuffer($buffer, [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8, $bmp.Width, $bmp.Height)
  } finally {
    $bmp.Dispose()
  }
  $task = $asTaskOcr.Invoke($null, @($engine.RecognizeAsync($soft)))
  $null = $task.Wait(-1)
  $result = $task.Result
  $soft.Dispose()
  $sb = New-Object System.Text.StringBuilder
  $null = $sb.Append('{"text":').Append((JsonText $result.Text)).Append(',"lines":[')
  $firstLine = $true
  foreach ($line in $result.Lines) {
    if (-not $firstLine) { $null = $sb.Append(',') }
    $firstLine = $false
    $null = $sb.Append('{"text":').Append((JsonText $line.Text)).Append(',"words":[')
    $firstWord = $true
    foreach ($word in $line.Words) {
      if (-not $firstWord) { $null = $sb.Append(',') }
      $firstWord = $false
      $box = $word.BoundingRect
      $null = $sb.Append('{"text":').Append((JsonText $word.Text))
      $null = $sb.AppendFormat(',"x":{0},"y":{1},"w":{2},"h":{3}}}', [math]::Round($box.X, 1), [math]::Round($box.Y, 1), [math]::Round($box.Width, 1), [math]::Round($box.Height, 1))
    }
    $null = $sb.Append(']}')
  }
  $null = $sb.Append(']}')
  $sb.ToString()
}

function Invoke-Request($req) {
  [TftScreen]::UseFile([string]$req.file)
  switch ($req.op) {
    'ping' { return '"pong"' }
    'window' { return [TftScreen]::WindowJson() }
    'probe' { return [TftScreen]::Probe([int[]]@($req.rects | ForEach-Object { $_ })) }
    'ocr' {
      $parts = @($req.regions | ForEach-Object { Read-Region $_ })
      return '[' + ($parts -join ',') + ']'
    }
    default { throw "unknown op $($req.op)" }
  }
}

[Console]::Out.WriteLine('{"id":0,"ok":true,"result":"ready"}')
[Console]::Out.Flush()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  if (-not $line.Trim()) { continue }
  $id = 0
  try {
    $req = $line | ConvertFrom-Json
    $id = [int]$req.id
    $out = Invoke-Request $req
    [Console]::Out.WriteLine('{"id":' + $id + ',"ok":true,"result":' + $out + '}')
  } catch {
    [Console]::Out.WriteLine('{"id":' + $id + ',"ok":false,"error":' + (JsonText $_.Exception.Message) + '}')
  }
  [Console]::Out.Flush()
}
