param(
  [Parameter(Mandatory=$true)][string]$PortableZip,
  [string]$OutputDirectory = ''
)
$ErrorActionPreference = 'Stop'
if (!$OutputDirectory) { $OutputDirectory = Join-Path $PSScriptRoot 'out' }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$inputZip = (Resolve-Path -LiteralPath $PortableZip).Path
$buildOut = [IO.Path]::GetFullPath($OutputDirectory)
New-Item -ItemType Directory -Force -Path $buildOut | Out-Null
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
if (!(Test-Path -LiteralPath $compiler)) { throw 'The Windows .NET Framework 4.x C# compiler is required.' }
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$brandIcon = Join-Path $repoRoot 'assets/branding/zhihang.ico'
if (!(Test-Path -LiteralPath $brandIcon)) { throw 'Brand icon is required.' }
$brandLogo = Join-Path $repoRoot 'assets/branding/zhihang-256.png'
if (!(Test-Path -LiteralPath $brandLogo)) { throw 'Brand PNG logo is required.' }
function Hash-Stream([IO.Stream]$Stream) { $sha=[Security.Cryptography.SHA256]::Create(); try { return ([BitConverter]::ToString($sha.ComputeHash($Stream))).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() } }
function Hash-File([string]$Path) { $stream=[IO.File]::OpenRead($Path); try { return Hash-Stream $stream } finally { $stream.Dispose() } }
$payloadHash=Hash-File $inputZip
$zip=[IO.Compression.ZipFile]::OpenRead($inputZip)
try {
  $files=@($zip.Entries | Where-Object { $_.Name.Length -gt 0 })
  $roots=@($files | ForEach-Object { $_.FullName.Split('/')[0] } | Select-Object -Unique)
  if ($roots.Count -ne 1) { throw 'Portable ZIP must have exactly one root directory.' }
  $root=$roots[0]
  $iconEntry=$zip.GetEntry("$root/assets/branding/zhihang.ico")
  if (!$iconEntry -or !$zip.GetEntry("$root/职航.exe")) { throw 'Portable package must include the branded launcher and icon.' }
  $iconStream=$iconEntry.Open(); try { $payloadIconHash=Hash-Stream $iconStream } finally { $iconStream.Dispose() }
  if ($payloadIconHash -ne (Hash-File $brandIcon)) { throw 'Portable and installer icons differ; rebuild the portable package.' }
  $releaseEntry=$zip.GetEntry("$root/RELEASE.json")
  if (!$releaseEntry) { throw 'Portable ZIP has no RELEASE.json.' }
  $reader=[IO.StreamReader]::new($releaseEntry.Open())
  try { $release=$reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
  if ($release.application -ne 'zhihang' -or $release.platform -ne 'win32-x64' -or $release.includesUserData -ne $false -or $release.bundledRuntime -ne $true -or $release.version -notmatch '^\d+\.\d+\.\d+$' -or $root -ne "zhihang-$($release.version)-windows-x64") { throw 'Input is not a clean versioned Zhihang Windows portable package.' }
  $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $manifestFiles=@(foreach($entry in $files) {
    $relative=$entry.FullName.Substring($root.Length+1)
    if (!$entry.FullName.StartsWith("$root/") -or $relative -match '(^/|\\|:|(^|/)\.\.?(/|$)|^(data|test-results|\.git|\.codex|\.venv-jobspy)/|^\.env($|\.))' -or !$seen.Add($relative)) { throw 'Input has unsafe, duplicate, or private paths.' }
    $entryStream=$entry.Open(); try { $hash=Hash-Stream $entryStream } finally { $entryStream.Dispose() }
    [ordered]@{path=$relative;size=$entry.Length;sha256=$hash}
  })
  $manifest=[ordered]@{schema=1;application='zhihang';version=$release.version;platform='win32-x64';root=$root;zipSha256=$payloadHash;expandedBytes=[long](($files | Measure-Object Length -Sum).Sum);files=$manifestFiles}
} finally { $zip.Dispose() }
$manifestPath=Join-Path $buildOut 'payload-manifest.json'
$utf8=[Text.UTF8Encoding]::new($false)
[IO.File]::WriteAllText($manifestPath,($manifest | ConvertTo-Json -Depth 6 -Compress),$utf8)
$manifestHash=Hash-File $manifestPath
$buildInfoPath=Join-Path $buildOut 'BuildInfo.cs'
$version=$release.version
$code=@"
using System.Reflection;
[assembly:AssemblyTitle("Zhihang Setup")]
[assembly:AssemblyDescription("Windows x64 per-user installer with verified embedded payload")]
[assembly:AssemblyProduct("Zhihang")]
[assembly:AssemblyVersion("$version.0")]
[assembly:AssemblyFileVersion("$version.0")]
namespace ZhihangInstaller { internal static class BuildInfo { internal const string Version="$version"; internal const string PayloadSha256="$payloadHash"; internal const string ManifestSha256="$manifestHash"; } }
"@
[IO.File]::WriteAllText($buildInfoPath,$code,$utf8)
$outputExe=Join-Path $buildOut "zhihang-$version-windows-x64-setup.exe"
$response=@(
  '/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001',
  ('/out:"{0}"' -f $outputExe),('/win32manifest:"{0}"' -f (Join-Path $PSScriptRoot 'Installer.manifest')),
  ('/win32icon:"{0}"' -f $brandIcon), ('/resource:"{0}",Zhihang.Logo.png' -f $brandLogo),
  '/reference:System.dll','/reference:System.Core.dll','/reference:System.Drawing.dll','/reference:System.Windows.Forms.dll','/reference:System.IO.Compression.dll','/reference:System.IO.Compression.FileSystem.dll','/reference:System.Web.Extensions.dll',
  ('/resource:"{0}",Zhihang.Payload.zip' -f $inputZip),('/resource:"{0}",Zhihang.Manifest.json' -f $manifestPath),
  ('"{0}"' -f (Join-Path $PSScriptRoot 'Installer.cs')),('"{0}"' -f $buildInfoPath)
)
$responsePath=Join-Path $buildOut 'compile.rsp'
[IO.File]::WriteAllLines($responsePath,$response,$utf8)
& $compiler "@$responsePath"
if ($LASTEXITCODE -ne 0) { throw 'Installer compilation failed.' }
$report=[ordered]@{result='BUILT';version=$version;platform='win32-x64';setup=$outputExe;bytes=(Get-Item -LiteralPath $outputExe).Length;sha256=(Hash-File $outputExe);payloadSha256=$payloadHash;manifestSha256=$manifestHash;files=$manifestFiles.Count;expandedBytes=$manifest.expandedBytes;requiresAdministrator=$false;signed=$false}
[IO.File]::WriteAllText((Join-Path $buildOut 'build-report.json'),($report | ConvertTo-Json -Depth 5),$utf8)
$report | ConvertTo-Json
