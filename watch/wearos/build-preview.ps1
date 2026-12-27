param(
  [string]$Sdk = "$env:LOCALAPPDATA\Android\Sdk",
  [string]$BuildTools = '36.0.0'
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$android = Join-Path $Sdk 'platforms/android-35/android.jar'
$tools = Join-Path $Sdk "build-tools/$BuildTools"
$build = Join-Path $repo 'work/daymark-wear'
$output = Join-Path $repo 'outputs/daymark-wear-preview.apk'
$classes = Join-Path $build 'classes'
$dex = Join-Path $build 'dex'
$keystore = Join-Path $build 'preview.keystore'
$unsigned = Join-Path $build 'unsigned.apk'
$aligned = Join-Path $build 'aligned.apk'

if (-not (Test-Path -LiteralPath $android -PathType Leaf)) { throw 'Install Android SDK 35 first.' }
$java = (Get-Command javac -ErrorAction Stop).Source
$javaInfo = & $java -J-XshowSettings:properties -version 2>&1 | ForEach-Object ToString
$jdk = (($javaInfo | Select-String '^\s*java.home = ' | Select-Object -First 1).Line -split ' = ',2)[1]
if (-not $jdk) { throw 'A JDK is required.' }
$env:JAVA_HOME = $jdk

function Invoke-BuildStep($Executable, [string[]]$Arguments) {
  & $Executable @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$Executable exited with code $LASTEXITCODE" }
}

New-Item -ItemType Directory -Force -Path $build,$classes,$dex,(Split-Path -Parent $output) | Out-Null
Invoke-BuildStep $java @('--release','11','-classpath',$android,'-d',$classes,(Join-Path $PSScriptRoot 'src/DaymarkWatch.java'))
$classFiles = @(Get-ChildItem -LiteralPath $classes -Filter '*.class' -Recurse | Select-Object -ExpandProperty FullName)
Invoke-BuildStep (Join-Path $tools 'd8.bat') (@('--lib',$android,'--min-api','30','--output',$dex) + $classFiles)
Invoke-BuildStep (Join-Path $tools 'aapt2.exe') @('link','-I',$android,'--manifest',(Join-Path $PSScriptRoot 'AndroidManifest.xml'),'-o',$unsigned,'--version-code','1','--version-name','0.1')
Push-Location $dex
try { Invoke-BuildStep (Join-Path $tools 'aapt.exe') @('add','-f',$unsigned,'classes.dex') }
finally { Pop-Location }
Invoke-BuildStep (Join-Path $tools 'zipalign.exe') @('-f','-p','4',$unsigned,$aligned)
if (-not (Test-Path -LiteralPath $keystore)) {
  Invoke-BuildStep (Join-Path $jdk 'bin/keytool.exe') @('-genkeypair','-noprompt','-keystore',$keystore,
    '-storepass','android','-keypass','android','-alias','preview','-keyalg','RSA','-keysize','2048',
    '-validity','10000','-dname','CN=Daymark Preview')
}
Invoke-BuildStep (Join-Path $tools 'apksigner.bat') @('sign','--ks',$keystore,'--ks-key-alias','preview','--ks-pass','pass:android',
  '--key-pass','pass:android','--v4-signing-enabled','false','--out',$output,$aligned)
Invoke-BuildStep (Join-Path $tools 'apksigner.bat') @('verify','--verbose',$output)
Write-Output $output
