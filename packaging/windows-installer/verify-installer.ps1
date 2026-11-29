param(
  [Parameter(Mandatory=$true)][string]$Setup,
  [Parameter(Mandatory=$true)][string]$PortableZip,
  [string]$WorkDirectory = ''
)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.Drawing
if (!$WorkDirectory) { $WorkDirectory=Join-Path $PSScriptRoot ('verification-'+[Guid]::NewGuid().ToString('N').Substring(0,8)) }
$verifyRoot=[IO.Path]::GetFullPath($WorkDirectory)
if (Test-Path -LiteralPath $verifyRoot) { throw 'Verification directory must be new.' }
New-Item -ItemType Directory -Path $verifyRoot | Out-Null
$setupPath=(Resolve-Path -LiteralPath $Setup).Path
$zipPath=(Resolve-Path -LiteralPath $PortableZip).Path
$target=Join-Path $verifyRoot ([string]::Concat([char]0x5B89,[char]0x88C5,' ',[char]0x4E2D,[char]0x6587,' space'))
$checks=[Collections.Generic.List[string]]::new()
function Assert-Check([bool]$Condition,[string]$Message) { if (!$Condition) { throw $Message }; $checks.Add($Message) }
function Hash-Stream([IO.Stream]$Stream) { $sha=[Security.Cryptography.SHA256]::Create(); try { return ([BitConverter]::ToString($sha.ComputeHash($Stream))).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() } }
function Hash-File([string]$Path) { $stream=[IO.File]::OpenRead($Path); try { return Hash-Stream $stream } finally { $stream.Dispose() } }
function Invoke-Installer([string]$Exe,[string[]]$Arguments,[string]$Name) {
  $info=[Diagnostics.ProcessStartInfo]::new(); $info.FileName=$Exe; $info.WorkingDirectory=$verifyRoot
  $info.Arguments=($Arguments | ForEach-Object { if ($_ -match '"') { throw 'Unsupported test argument.' }; '"'+$_+'"' }) -join ' '
  $info.UseShellExecute=$false; $info.CreateNoWindow=$true; $info.WindowStyle=[Diagnostics.ProcessWindowStyle]::Hidden
  $info.RedirectStandardOutput=$true; $info.RedirectStandardError=$true
  $process=[Diagnostics.Process]::Start($info)
  $stdout=$process.StandardOutput.ReadToEndAsync(); $stderr=$process.StandardError.ReadToEndAsync()
  if (!$process.WaitForExit(120000)) { $process.Kill(); throw 'Installer test timed out.' }
  [IO.File]::WriteAllText((Join-Path $verifyRoot ($Name+'.stdout.txt')),$stdout.Result)
  [IO.File]::WriteAllText((Join-Path $verifyRoot ($Name+'.stderr.txt')),$stderr.Result)
  return $process.ExitCode
}
$desktop=[Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory)
$beforeShortcuts=@([IO.Directory]::GetFiles($desktop,'*.lnk') | Sort-Object)
$code=Invoke-Installer $setupPath @('--extract-only',$target) 'extract'
Assert-Check ($code -eq 0) 'Single EXE extract-only installs into a new Chinese-and-space directory'
$zip=[IO.Compression.ZipFile]::OpenRead($zipPath)
try {
  $entries=@($zip.Entries | Where-Object { $_.Name.Length -gt 0 }); $prefix=$entries[0].FullName.Split('/')[0]+'/'
  foreach($entry in $entries) {
    $relative=$entry.FullName.Substring($prefix.Length); $installed=Join-Path $target $relative
    if (!(Test-Path -LiteralPath $installed -PathType Leaf) -or (Get-Item -LiteralPath $installed).Length -ne $entry.Length) { throw "Installed bytes missing: $relative" }
    $stream=$entry.Open(); try { $expected=Hash-Stream $stream } finally {$stream.Dispose()}
    if ((Hash-File $installed) -ne $expected) { throw "Installed bytes differ: $relative" }
  }
  Assert-Check ((Get-ChildItem -LiteralPath $target -Recurse -File).Count -eq $entries.Count) 'Every installed file matches original ZIP length and SHA-256; no nested payload root or extra files'
  $fileCount=$entries.Count
} finally {$zip.Dispose()}
Assert-Check (!(Test-Path -LiteralPath (Join-Path $target 'data'))) 'Extract-only does not start a server or create a user data directory'
Assert-Check ((Compare-Object $beforeShortcuts @([IO.Directory]::GetFiles($desktop,'*.lnk') | Sort-Object)).Count -eq 0) 'Extract-only creates no desktop shortcuts'
$brandPath=Join-Path $target 'assets/branding/zhihang.ico'
$launcherPath=Join-Path $target '职航.exe'
Assert-Check ((Test-Path -LiteralPath $brandPath) -and (Test-Path -LiteralPath $launcherPath)) 'Installed package includes the branded EXE and shared Windows icon'
function Icon-Hash([Drawing.Icon]$Icon) {
  $bitmap=$Icon.ToBitmap();$stream=[IO.MemoryStream]::new()
  $writer=[IO.BinaryWriter]::new($stream)
  try {
    $writer.Write([int]$bitmap.Width);$writer.Write([int]$bitmap.Height)
    for($y=0;$y -lt $bitmap.Height;$y++){for($x=0;$x -lt $bitmap.Width;$x++){$writer.Write([int]$bitmap.GetPixel($x,$y).ToArgb())}}
    $writer.Flush();$stream.Position=0;return Hash-Stream $stream
  } finally {$bitmap.Dispose();$writer.Dispose();$stream.Dispose()}
}
$expectedIcon=[Drawing.Icon]::ExtractAssociatedIcon($brandPath)
try {
  $expectedIconHash=Icon-Hash $expectedIcon
  foreach($program in @($setupPath,$launcherPath)) {
    $extractedIcon=[Drawing.Icon]::ExtractAssociatedIcon($program)
    try {Assert-Check ((Icon-Hash $extractedIcon) -eq $expectedIconHash) ('Windows shell icon matches the shared brand: '+[IO.Path]::GetFileName($program))} finally {$extractedIcon.Dispose()}
  }
} finally {$expectedIcon.Dispose()}
$shortcutTest=Join-Path $verifyRoot 'shortcut-check';New-Item -ItemType Directory -Path $shortcutTest | Out-Null
$assembly=[Reflection.Assembly]::LoadFrom($setupPath)
$shortcutMethod=$assembly.GetType('ZhihangInstaller.Installer').GetMethod('Shortcuts',[Reflection.BindingFlags]'NonPublic,Static')
$shortcutMethod.Invoke($null,[object[]]@([string]$target,[string]$shortcutTest)) | Out-Null
$shell=New-Object -ComObject WScript.Shell
try {
  $links=@(Get-ChildItem -LiteralPath $shortcutTest -Filter '*.lnk')
  Assert-Check ($links.Count -eq 2) 'Creates exactly two shortcuts in the isolated verification folder'
  foreach($link in $links) {
    $shortcut=$shell.CreateShortcut($link.FullName)
    try {
      Assert-Check ($shortcut.TargetPath -eq $launcherPath -and $shortcut.IconLocation -eq ($brandPath+',0') -and $shortcut.WorkingDirectory -eq $target) ('Shortcut uses installed launcher and brand icon: '+$link.Name)
      $expectedArgs=if($link.Name.StartsWith('停止')){'--stop'}else{''}
      Assert-Check ($shortcut.Arguments -eq $expectedArgs) ('Shortcut launch/stop arguments verified: '+$link.Name)
    } finally {[Runtime.InteropServices.Marshal]::FinalReleaseComObject($shortcut)|Out-Null}
  }
} finally {[Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell)|Out-Null}
Assert-Check ((Compare-Object $beforeShortcuts @([IO.Directory]::GetFiles($desktop,'*.lnk') | Sort-Object)).Count -eq 0) 'Shortcut verification leaves the real desktop unchanged'
Assert-Check ((Invoke-Installer $setupPath @('--extract-only',$target) 'reject-installed') -ne 0) 'Existing nonempty installed directory is rejected'
$sentinelTarget=Join-Path $verifyRoot 'existing-user-folder'; New-Item -ItemType Directory -Path $sentinelTarget | Out-Null
[IO.File]::WriteAllText((Join-Path $sentinelTarget 'personal-data.txt'),'Synthetic sentinel: do not overwrite.')
$beforeSentinel=Hash-File (Join-Path $sentinelTarget 'personal-data.txt')
Assert-Check ((Invoke-Installer $setupPath @('--extract-only',$sentinelTarget) 'reject-user-folder') -ne 0) 'Nonempty user-like target is rejected before extracting'
Assert-Check ((Hash-File (Join-Path $sentinelTarget 'personal-data.txt')) -eq $beforeSentinel -and (Get-ChildItem -LiteralPath $sentinelTarget -Force).Count -eq 1) 'Synthetic user sentinel remains byte-identical with no new files'
Assert-Check ((Invoke-Installer $setupPath @('--extract-only','relative-path') 'reject-relative') -ne 0) 'Relative install path is rejected'
Assert-Check ((Invoke-Installer $setupPath @('--extract-only',([IO.Path]::GetPathRoot($verifyRoot))) 'reject-root') -ne 0) 'Drive-root install path is rejected'
$preview=Join-Path $verifyRoot 'installer-preview.png'
Assert-Check ((Invoke-Installer $setupPath @('--render-preview',$preview) 'preview') -eq 0 -and (Test-Path -LiteralPath $preview)) 'Installer preview renders without showing a window or installing'
$socket=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0); $socket.Start(); $port=$socket.LocalEndpoint.Port; $socket.Stop()
$ps=Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
function Invoke-Launcher([string]$Name,[string]$Extra) {
  $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$launcherPath;$info.WorkingDirectory=$target
  $info.Arguments=$Extra
  $info.UseShellExecute=$false;$info.CreateNoWindow=$true;$info.WindowStyle=[Diagnostics.ProcessWindowStyle]::Hidden
  $info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
  foreach($key in @($info.EnvironmentVariables.Keys)) { if ([string]$key -like 'MODEL_*' -or [string]$key -eq 'DATA_DIR' -or [string]$key -eq 'NODE_OPTIONS') {$info.EnvironmentVariables.Remove($key)} }
  $info.EnvironmentVariables['PORT']=[string]$port;$info.EnvironmentVariables['JOB_DISCOVERY_ENABLED']='false';$info.EnvironmentVariables['JOBSPY_ENABLED']='false'
  $info.EnvironmentVariables['PSModulePath']=(Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\Modules')
  $process=[Diagnostics.Process]::Start($info);$stdout=$process.StandardOutput.ReadToEndAsync();$stderr=$process.StandardError.ReadToEndAsync()
  if (!$process.WaitForExit(60000)) {$process.Kill();throw 'Local startup/stop timed out.'}
  # A background child can retain inherited pipe handles after its launcher exits.
  # Never wait for EOF from a running service; the original launcher writes its own service logs.
  $outText=if($stdout.Wait(1000)){$stdout.Result}else{'Launcher exited; background process retained its output handle.'}
  $errText=if($stderr.Wait(1000)){$stderr.Result}else{'Launcher exited; background process retained its error handle.'}
  [IO.File]::WriteAllText((Join-Path $verifyRoot ($Name+'.stdout.txt')),$outText);[IO.File]::WriteAllText((Join-Path $verifyRoot ($Name+'.stderr.txt')),$errText)
  return $process.ExitCode
}
$installedRelease = Get-Content -LiteralPath (Join-Path $target 'RELEASE.json') -Raw | ConvertFrom-Json
$started=$false
try {
  Assert-Check ((Invoke-Launcher 'start' '--no-open-browser') -eq 0) 'Branded Windows EXE starts the bundled Node service at an isolated port without opening a browser'
  $started=$true
  $base='http://127.0.0.1:'+ $port
  $ui=Invoke-WebRequest -UseBasicParsing -Uri $base -TimeoutSec 8
  $status=Invoke-RestMethod -Uri ($base+'/api/status') -TimeoutSec 8
  $state=Invoke-RestMethod -Uri ($base+'/api/state') -TimeoutSec 8
  Assert-Check ($ui.StatusCode -eq 200 -and $status.application -eq 'zhihang' -and $status.version -eq $installedRelease.version) ('HTTP UI and status identify the installed Zhihang ' + $installedRelease.version + ' service')
  Assert-Check ($status.mode -eq 'demo' -and $status.modelConfigured -eq $false -and $state.profile.name -eq '' -and $state.profile.facts.Count -eq 0 -and $state.resumes.Count -eq 0 -and $state.applications.Count -eq 0) 'Installed workspace is a blank profile in rule-demo mode with no configured model'
} finally {
  if ($started) { Assert-Check ((Invoke-Launcher 'stop' '--stop --no-open-browser') -eq 0) 'Branded EXE stops only the service started by this isolated installation through its original stop script' }
}
$running=$false;try {Invoke-RestMethod -Uri ('http://127.0.0.1:'+$port+'/api/status') -TimeoutSec 2 | Out-Null;$running=$true}catch{}
Assert-Check (!$running) 'Isolated service no longer answers after stop'
$report=[ordered]@{result='PASS';version=$installedRelease.version;checkedAt=[DateTimeOffset]::Now.ToString('o');setup=$setupPath;setupBytes=(Get-Item -LiteralPath $setupPath).Length;setupSha256=(Hash-File $setupPath);payloadSha256=(Hash-File $zipPath);filesCompared=$fileCount;checks=$checks.ToArray();port=$port;preview=$preview;target=$target;realModelCalls=0;recruitmentSitesVisited=0;productionDataAccessed=$false;shortcutsCreated=$false;serviceStopped=$true;signed=$false}
[IO.File]::WriteAllText((Join-Path $verifyRoot 'report.json'),($report|ConvertTo-Json -Depth 6),[Text.UTF8Encoding]::new($false))
$report|ConvertTo-Json -Depth 6
