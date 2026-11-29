param([string]$OutputDirectory = '')
$ErrorActionPreference = 'Stop'
$taskRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
if (!$OutputDirectory) { $OutputDirectory = Join-Path $PSScriptRoot 'out' }
$taskOut = [IO.Path]::GetFullPath($OutputDirectory)
New-Item -ItemType Directory -Force -Path $taskOut | Out-Null
$taskCompiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
if (!(Test-Path -LiteralPath $taskCompiler)) { throw 'Windows .NET Framework 4.x C# compiler is required.' }
$taskIcon = Join-Path $taskRepo 'assets/branding/zhihang.ico'
if (!(Test-Path -LiteralPath $taskIcon)) { throw 'Brand icon is required.' }
$taskPackage = Get-Content -LiteralPath (Join-Path $taskRepo 'package.json') -Raw | ConvertFrom-Json
$taskVersion = $taskPackage.version
if ($taskVersion -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid package version.' }
$taskUtf8 = [Text.UTF8Encoding]::new($false)
$taskBuildInfo = Join-Path $taskOut 'BuildInfo.cs'
$taskInfo = @"
using System.Reflection;
[assembly:AssemblyTitle("职航")]
[assembly:AssemblyDescription("职航 Windows 启动器")]
[assembly:AssemblyProduct("职航")]
[assembly:AssemblyVersion("$taskVersion.0")]
[assembly:AssemblyFileVersion("$taskVersion.0")]
"@
[IO.File]::WriteAllText($taskBuildInfo, $taskInfo, $taskUtf8)
$taskExe = Join-Path $taskOut '职航.exe'
$taskResponse = @(
  '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001',
  ('/out:"{0}"' -f $taskExe), ('/win32icon:"{0}"' -f $taskIcon),
  ('/win32manifest:"{0}"' -f (Join-Path $PSScriptRoot 'Launcher.manifest')),
  '/reference:System.dll', '/reference:System.Windows.Forms.dll',
  ('"{0}"' -f (Join-Path $PSScriptRoot 'Launcher.cs')), ('"{0}"' -f $taskBuildInfo)
)
$taskResponsePath = Join-Path $taskOut 'compile.rsp'
[IO.File]::WriteAllLines($taskResponsePath, $taskResponse, $taskUtf8)
& $taskCompiler "@$taskResponsePath"
if ($LASTEXITCODE -ne 0) { throw 'Launcher compilation failed.' }
$taskHasher = [Security.Cryptography.SHA256]::Create()
try { $taskHash = ([BitConverter]::ToString($taskHasher.ComputeHash([IO.File]::ReadAllBytes($taskExe)))).Replace('-', '').ToLowerInvariant() } finally { $taskHasher.Dispose() }
$taskReport = [ordered]@{ result='BUILT'; version=$taskVersion; executable=$taskExe; bytes=(Get-Item -LiteralPath $taskExe).Length; sha256=$taskHash; icon=$taskIcon; requiresAdministrator=$false }
[IO.File]::WriteAllText((Join-Path $taskOut 'build-report.json'), ($taskReport | ConvertTo-Json), $taskUtf8)
$taskReport | ConvertTo-Json
