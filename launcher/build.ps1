[CmdletBinding()]
param([string]$OutputPath)

$ErrorActionPreference = 'Stop'

$project = Split-Path -Parent $PSScriptRoot
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $framework)) {
    $framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
}
if (-not (Test-Path -LiteralPath $framework)) {
    throw 'The .NET Framework 4.x C# compiler was not found.'
}

$source = Join-Path $PSScriptRoot 'Launcher.cs'
$setup = Join-Path $PSScriptRoot 'ApiKeySetup.cs'
$outputName = ([string][char]0x5C0F) + ([string][char]0x660E) + '.exe'
$output = if ($OutputPath) { $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputPath) } else { Join-Path $project $outputName }
& $framework /nologo /codepage:65001 /target:winexe /platform:anycpu /optimize+ "/out:$output" /reference:System.dll /reference:System.Core.dll /reference:System.Drawing.dll /reference:System.Security.dll /reference:System.Windows.Forms.dll $source $setup
if ($LASTEXITCODE -ne 0) { throw 'Could not compile the Windows launcher.' }

Write-Output $output
