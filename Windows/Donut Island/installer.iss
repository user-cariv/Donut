#ifndef MyAppVersion
  #define MyAppVersion "1.0.0"
#endif
#ifndef PublishDir
  #define PublishDir "publish\win-x64"
#endif

[Setup]
AppId={{7D58F536-2F8C-4D7B-9857-3C2E8F8B5C4F}
AppName=Donut Island
AppVersion={#MyAppVersion}
AppPublisher=Donut Studio
DefaultDirName={localappdata}\Programs\Donut Island
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=installer
OutputBaseFilename=Install Donut Island
SetupIconFile=Assets\DonutIsland.ico
UninstallDisplayName=Donut Island
UninstallDisplayIcon={app}\WinIsland.exe
CloseApplications=yes
RestartApplications=no
Compression=lzma2
SolidCompression=yes
WizardStyle=modern

[Files]
Source: "{#PublishDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "AppxManifest.xml"; DestDir: "{app}"; Flags: ignoreversion
Source: "Install-Donut-Island.ps1"; DestDir: "{app}"; Flags: ignoreversion
Source: "Unregister-Donut-Island.ps1"; DestDir: "{app}"; Flags: ignoreversion

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "WinIsland"; ValueData: """{app}\WinIsland.exe"""; Flags: uninsdeletevalue; Check: ShouldRegisterAutostart

[UninstallRun]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\Unregister-Donut-Island.ps1"""; Flags: runhidden waituntilterminated; RunOnceId: "UnregisterDonutIsland"

[UninstallDelete]
Type: filesandordirs; Name: "{userappdata}\WinIsland"
Type: filesandordirs; Name: "{app}\Assets"

[Code]
function IsUpdateInstall: Boolean;
begin
  Result := CompareText(ExpandConstant('{param:ISLANDUPDATE|0}'), '1') = 0;
end;

function ShouldRegisterAutostart: Boolean;
var
  ExistingCommand: String;
begin
  Result := not IsUpdateInstall;
  if IsUpdateInstall then
    Result := RegQueryStringValue(HKCU,
      'Software\Microsoft\Windows\CurrentVersion\Run', 'WinIsland', ExistingCommand);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
  RegisterScript: String;
  PowerShell: String;
  AppExe: String;
begin
  if CurStep = ssPostInstall then
  begin
    PowerShell := ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe');
    RegisterScript := ExpandConstant('{app}\Install-Donut-Island.ps1');
    if not Exec(PowerShell, '-NoProfile -ExecutionPolicy Bypass -File "' + RegisterScript + '"',
      '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
      ResultCode := -1;

    if ResultCode <> 0 then
    begin
      Log('Windows package registration failed. Developer Mode may need to be enabled.');
      if not WizardSilent then
        MsgBox('Donut Island was installed, but Windows could not register it for notification access.'#13#10#13#10 +
          'Turn on Developer Mode in Settings > System > For developers, then run the installer again.',
          mbError, MB_OK);
    end;
  end;

  if CurStep = ssDone then
  begin
    AppExe := ExpandConstant('{app}\WinIsland.exe');
    if not Exec(AppExe, '', '', SW_SHOWNORMAL, ewNoWait, ResultCode) then
      Log('Donut Island could not be started after installation.');
  end;
end;
