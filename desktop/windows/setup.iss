; Saxi Watcher's Windows installer (Inno Setup 6). Built by .github/workflows/watchers.yml:
;   build\python\   Python's own "embeddable" package (python.org), so nobody needs Python installed
;   build\packaged  an empty file: tells saxi-watcher.py it runs from where an installer put it
; Installs for the person who runs it (no administrator question), into %LOCALAPPDATA%\Programs\Saxi Watcher.
; The watcher itself makes its Startup shortcut and links the PC (saxi-watcher.py open), and undoes both on uninstall.

[Setup]
AppId={{8C1B6F0E-5A3D-4E7B-9C2A-6D1F4B8E3A70}
AppName=Saxi Watcher
AppVersion={#Version}
AppPublisher=Saxi
AppPublisherURL=https://www.saxi.me/watcher
DefaultDirName={localappdata}\Programs\Saxi Watcher
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=..\..\dist
OutputBaseFilename=SaxiWatcherSetup
SetupIconFile=saxi.ico
UninstallDisplayIcon={app}\saxi.ico
UninstallDisplayName=Saxi Watcher
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
CloseApplications=no
; One Setup at a time: a second one would be replacing Python's files just as the first starts the watcher from them.
SetupMutex=SaxiWatcherSetup

[Files]
Source: "build\python\*"; DestDir: "{app}\python"; Flags: recursesubdirs ignoreversion
Source: "..\saxi-watcher.py"; DestDir: "{app}"; Flags: ignoreversion
Source: "build\packaged"; DestDir: "{app}"; Flags: ignoreversion
Source: "saxi.ico"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{userprograms}\Saxi Watcher"; Filename: "{app}\python\pythonw.exe"; Parameters: """{app}\saxi-watcher.py"" open"; WorkingDir: "{app}"; IconFilename: "{app}\saxi.ico"

[Run]
Filename: "{app}\python\pythonw.exe"; Parameters: """{app}\saxi-watcher.py"" open"; Description: "Link this PC to Saxi and start watching"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{app}\python\python.exe"; Parameters: """{app}\saxi-watcher.py"" uninstall"; Flags: runhidden; RunOnceId: "SaxiWatcherOff"

[UninstallDelete]
Type: files; Name: "{userstartup}\Saxi Watcher.lnk"
Type: filesandordirs; Name: "{app}\python"

[Code]
// Windows won't replace or remove Python's files while a program runs from them (Setup stops at "DeleteFile failed;
// code 5"). A watcher that's watching is asked to stop first, so it sends what it has. That reaches only the one
// that's watching: one still waiting to be linked, or showing its message, or too slow to stop, is ended here.
// Only programs running from this folder's Python are touched.
procedure StopWatcher;
var
  Dir, Path: String;
  Locator, Wmi, List, P: Variant;
  Code, I, Tries: Integer;
  Found: Boolean;
begin
  Dir := ExpandConstant('{app}\python\');
  if FileExists(Dir + 'python.exe') then
    Exec(Dir + 'python.exe', '"' + ExpandConstant('{app}\saxi-watcher.py') + '" stop', '', SW_HIDE, ewWaitUntilTerminated, Code);
  try
    Locator := CreateOleObject('WbemScripting.SWbemLocator');
    Wmi := Locator.ConnectServer('.', 'root\CIMV2');
    for Tries := 1 to 20 do begin   // up to 5 s for them to be gone
      Found := False;
      List := Wmi.ExecQuery('SELECT * FROM Win32_Process WHERE Name = "python.exe" OR Name = "pythonw.exe"');
      for I := 0 to List.Count - 1 do begin
        P := List.ItemIndex(I);
        if not VarIsNull(P.ExecutablePath) then begin
          Path := P.ExecutablePath;
          if Pos(Lowercase(Dir), Lowercase(Path)) = 1 then begin
            Found := True;
            try
              P.Terminate();
            except   // it ended by itself in the meantime
            end;
          end;
        end;
      end;
      if not Found then
        Break;
      Sleep(250);
    end;
  except   // no WMI on this PC: Setup goes on as it used to
    Log('StopWatcher: ' + GetExceptionMessage);
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  StopWatcher;
  Result := '';
end;

// Before [UninstallRun]: otherwise Python's folder stays behind.
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
    StopWatcher;
end;
