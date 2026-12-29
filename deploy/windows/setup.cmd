@echo off
rem Lets the panel @URL@ open files in the editor of this computer. Nothing needs administrator rights.
rem To remove it: delete the folder %LOCALAPPDATA%\Airlink and the registry key HKEY_CURRENT_USER\Software\Classes\airlink
set "AIRLINK_SETUP=%~f0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$t = [IO.File]::ReadAllText($env:AIRLINK_SETUP); Invoke-Expression $t.Substring($t.IndexOf('#' + 'SETUP'))"
pause
exit /b
#SETUP
$ErrorActionPreference = 'Stop'
try {
  $data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('@DATA@')) | ConvertFrom-Json
  $dir = Join-Path $env:LOCALAPPDATA 'Airlink'
  New-Item -ItemType Directory -Force (Join-Path $dir 'panels') | Out-Null
  $source = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($data.source))
  $refs = 'System.dll', 'System.Core.dll', 'System.Drawing.dll', 'System.Windows.Forms.dll', 'System.Web.Extensions.dll'
  $new = Join-Path $dir ('new-' + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory $new | Out-Null
  Add-Type -TypeDefinition $source -ReferencedAssemblies $refs -OutputType WindowsApplication -OutputAssembly (Join-Path $new 'airlink.exe')
  Add-Type -TypeDefinition $source -ReferencedAssemblies $refs -OutputType ConsoleApplication -OutputAssembly (Join-Path $new 'airlink-console.exe')
  # Windows locks programs that are running, but they can be renamed. The next setup removes them.
  Get-ChildItem $dir -Filter 'old-*.exe' | Remove-Item -Force -ErrorAction SilentlyContinue
  foreach ($name in 'airlink.exe', 'airlink-console.exe') {
    $to = Join-Path $dir $name
    if (Test-Path $to) { [IO.File]::Move($to, (Join-Path $dir ('old-' + [Guid]::NewGuid().ToString('N') + '.exe'))) }
    [IO.File]::Move((Join-Path $new $name), $to)
  }
  Get-ChildItem $dir -Filter 'old-*.exe' | Remove-Item -Force -ErrorAction SilentlyContinue
  Remove-Item $new
  $json = @{ url = $data.url; ca = $data.ca } | ConvertTo-Json
  [IO.File]::WriteAllText((Join-Path $dir ('panels\' + $data.host.Replace(':', '_') + '.json')), $json)
  $class = 'HKCU:\Software\Classes\airlink'
  New-Item -Force "$class\shell\open\command" | Out-Null
  Set-ItemProperty $class '(default)' 'URL:Airlink'
  Set-ItemProperty $class 'URL Protocol' ''
  Set-ItemProperty "$class\shell\open\command" '(default)' ('"' + (Join-Path $dir 'airlink.exe') + '" "%1"')
  Write-Host ''
  Write-Host ('Done. Version ' + $data.version + ' is installed.') -ForegroundColor Green
  Write-Host 'Close console windows that are still open, and open them again from the panel.'
  Write-Host 'Files open in VS Code, Notepad++, Sublime Text or Notepad, whichever is found first.'
  Write-Host ('For another editor, write its full path into ' + (Join-Path $dir 'editor.txt'))
} catch {
  Write-Host ''
  Write-Host ('That did not work: ' + $_.Exception.Message) -ForegroundColor Red
}
