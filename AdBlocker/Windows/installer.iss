; Inno Setup script for Donut Blocker.  Build with build.ps1 (or open in the Inno Setup compiler).
#define AppName "Donut Blocker"
#ifndef AppVersion
  #define AppVersion "1.0.3"
#endif
#define AppExe "DonutBlocker.exe"

[Setup]
AppId={{6F2A7C1E-3B7D-4E55-9C0A-D07B10CCB001}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName}
UninstallDisplayName={#AppName}
AppPublisher=Donut
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
OutputDir=installer-output
OutputBaseFilename=Install Donut Blocker
SetupIconFile=DonutBlocker\Assets\icon.ico
UninstallDisplayIcon={app}\{#AppExe}
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; Flags: unchecked
Name: "autostart"; Description: "Start Donut Blocker when I sign in to Windows"; Flags: unchecked

[Files]
Source: "publish\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "Fix Internet.bat"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\{#AppExe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Run]
; Turn on "start with Windows" (an elevated scheduled task, so there is no prompt at every sign-in).
Filename: "{app}\{#AppExe}"; Parameters: "--enable-startup"; Flags: runhidden waituntilterminated; Tasks: autostart
Filename: "{app}\{#AppExe}"; Description: "Start {#AppName}"; Flags: nowait postinstall skipifsilent runascurrentuser
Filename: "{app}\{#AppExe}"; Flags: nowait skipifnotsilent; Check: IsAppUpdate

[UninstallRun]
Filename: "{sys}\schtasks.exe"; Parameters: "/Delete /TN ""Donut Blocker"" /F"; Flags: runhidden waituntilterminated; RunOnceId: "RemoveTask"

[UninstallDelete]
Type: filesandordirs; Name: "{userappdata}\DonutBlocker"
Type: filesandordirs; Name: "{app}\update"

[Code]
function IsAppUpdate(): Boolean;
begin
  Result := ExpandConstant('{param:DONUTUPDATE|0}') = '1';
end;

function StopAndRestore(): Boolean;
var
  ExitCode: Integer;
  InstalledExe: String;
begin
  InstalledExe := ExpandConstant('{app}\{#AppExe}');
  Result := not FileExists(InstalledExe);
  if not Result then
    Result := Exec(InstalledExe, '--maintenance', '', SW_HIDE, ewWaitUntilTerminated, ExitCode) and (ExitCode = 0);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if not StopAndRestore() then
    Result := 'Donut Blocker could not restore DNS. Open the app, turn protection off, and try again.';
end;

function InitializeUninstall(): Boolean;
begin
  Result := StopAndRestore();
  if not Result then
    MsgBox('Donut Blocker could not restore DNS. Open the app, turn protection off, and try uninstalling again.', mbError, MB_OK);
end;
