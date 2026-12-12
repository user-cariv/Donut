; Inno Setup script for Donut Blocker.  Build with build.ps1 (or open in the Inno Setup compiler).
#define AppName "Donut Blocker"
#ifndef AppVersion
  #define AppVersion "1.0.5"
#endif
#ifndef ExtensionVersion
  #define ExtensionVersion "0.0.0"
#endif
#define AppExe "DonutBlocker.exe"

[Setup]
AppId={{6F2A7C1E-3B7D-4E55-9C0A-D07B10CCB001}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName}
UninstallDisplayName={#AppName}
AppPublisher=Donut Studio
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

[InstallDelete]
Type: files; Name: "{app}\Extension\Open Chrome Extensions.url"
Type: filesandordirs; Name: "{app}\browser-extension-links"

[Dirs]
Name: "{app}\browser-extension"; Attribs: hidden
Name: "{app}\browser-extension\_metadata"; Permissions: users-modify
Name: "{app}\Extension\browser-extension\_metadata"; Permissions: users-modify

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\{#AppExe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Run]
; Turn on "start with Windows" (an elevated scheduled task, so there is no prompt at every sign-in).
Filename: "{app}\{#AppExe}"; Parameters: "--enable-startup"; Flags: runhidden waituntilterminated; Tasks: autostart
Filename: "{app}\{#AppExe}"; Parameters: "{code:GetExtensionUpdateArgs}"; Description: "Start {#AppName}"; Flags: nowait postinstall skipifsilent runascurrentuser
Filename: "{app}\{#AppExe}"; Parameters: "{code:GetExtensionUpdateArgs}"; Flags: nowait skipifnotsilent; Check: IsAppUpdate

[UninstallRun]
Filename: "{sys}\schtasks.exe"; Parameters: "/Delete /TN ""Donut Blocker"" /F"; Flags: runhidden waituntilterminated; RunOnceId: "RemoveTask"

[UninstallDelete]
Type: filesandordirs; Name: "{userappdata}\DonutBlocker"
Type: filesandordirs; Name: "{app}\update"

[Code]
var
  ExtensionUpdated: Boolean;

function IsAppUpdate(): Boolean;
begin
  Result := ExpandConstant('{param:DONUTUPDATE|0}') = '1';
end;

function GetExtensionUpdateArgs(Param: String): String;
begin
  Result := '';
  if ExtensionUpdated then Result := '--extension-updated';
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
var
  InstalledExtensionVersion: AnsiString;
begin
  Result := '';
  ExtensionUpdated := FileExists(ExpandConstant('{app}\{#AppExe}'));
  if ExtensionUpdated then
    if LoadStringFromFile(ExpandConstant('{app}\Extension\browser-extension\bundle-version.txt'), InstalledExtensionVersion) then
      ExtensionUpdated := Trim(InstalledExtensionVersion) <> '{#ExtensionVersion}';
  if not StopAndRestore() then
    Result := 'Donut Blocker could not restore DNS. Open the app, turn protection off, and try again.';
end;

function InitializeUninstall(): Boolean;
begin
  Result := StopAndRestore();
  if not Result then
    MsgBox('Donut Blocker could not restore DNS. Open the app, turn protection off, and try uninstalling again.', mbError, MB_OK);
end;
