#ifndef AppVersion
  #error AppVersion must be supplied by build-win-installer.ps1
#endif
#ifndef ProfileId
  #error ProfileId must be supplied by build-win-installer.ps1
#endif
#ifndef ProductName
  #error ProductName must be supplied by build-win-installer.ps1
#endif
#ifndef PackageName
  #error PackageName must be supplied by build-win-installer.ps1
#endif
; 发布资产文件名前缀（统一后缀产品名 WorkBabby-CN / WorkBabby-AI / CodeBabby-CN /
; CodeBabby-AI），与内部包名 PackageName 同源：PackageName 继续决定图标等包内文件名。
#ifndef AssetPrefix
  #error AssetPrefix must be supplied by build-win-installer.ps1
#endif
#ifndef AppGuid
  #error AppGuid must be supplied by build-win-installer.ps1
#endif
#ifndef StageRoot
  #error StageRoot must be supplied by build-win-installer.ps1
#endif
#ifndef OutputDir
  #error OutputDir must be supplied by build-win-installer.ps1
#endif
#ifndef StartDescription
  #error StartDescription must be supplied by build-win-installer.ps1
#endif
; 原生启动器文件名跟随产品（WorkBabbyLauncher.exe / CodeBabbyLauncher.exe / CodeBabbyAILauncher.exe …）。
; build-win-installer.ps1 会从暂存 ZIP 里探测实际名字并传进来；缺省保持旧名，
; 兼容只跑旧参数的历史构建。
#ifndef LauncherFile
  #define LauncherFile "WorkBabbyLauncher.exe"
#endif
; 图标同样跟随产品：暂存目录里是 <fileBase>.ico（WorkBabby.ico / CodeBabby.ico / CodeBabbyAI.ico …），
; build-win-installer.ps1 从 ZIP 里探测实际文件名并传入。缺省保持旧名兼容历史构建。
#ifndef IconFile
  #define IconFile "WorkBabby.ico"
#endif

#define AppUrl "https://github.com/M87shaonv/WorkBabby"

[Setup]
AppId={#AppGuid}
AppName={#ProductName}
AppVersion={#AppVersion}
AppVerName={#ProductName} {#AppVersion}
AppPublisher={#ProductName} 团队
AppPublisherURL={#AppUrl}
AppSupportURL={#AppUrl}
AppUpdatesURL=https://github.com/M87shaonv/WorkBabby/releases
DefaultDirName={localappdata}\Programs\{#ProductName}
DefaultGroupName={#ProductName}
DisableProgramGroupPage=yes
; 改名后的开菜单分组始终用新品牌名；旧品牌分组由 [Code] 在升级成功后清理。
UsePreviousGroup=no
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
WizardStyle=modern
UninstallStyle=modern
Compression=lzma2/ultra64
SolidCompression=yes
OutputDir={#OutputDir}
OutputBaseFilename={#AssetPrefix}-Setup-{#AppVersion}
SetupLogging=yes
; 安装器自身与「应用和功能」卸载项必须显示产品图标；缺省时 Inno 用自带默认图标。
SetupIconFile={#StageRoot}\scripts\{#IconFile}
UninstallDisplayIcon={app}\scripts\{#IconFile}
CloseApplications=no
RestartApplications=no
RestartIfNeededByRun=no
MinVersion=10.0
UninstallDisplayName={#ProductName} {#AppVersion}

[Languages]
Name: "chinesesimplified"; MessagesFile: "ChineseSimplified.isl"

[Files]
Source: "{#StageRoot}\{#LauncherFile}"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StageRoot}\{#LauncherFile}"; Flags: dontcopy
; NOTICE 的第三方 MIT 归属要求随每份分发物携带；便携包在 ZIP 根目录，安装包落到 {app}。
Source: "{#StageRoot}\NOTICE"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StageRoot}\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StageRoot}\LICENSE.AGPL-3.0.txt"; DestDir: "{app}"; Flags: ignoreversion
; 产品图标固定装成 scripts\<fileBase>.ico（与便携包、daemon 图标路由、自定义图标写回路径一致）；
; 不能改名带版本号，否则标题栏按固定名取图会 404 显示破图，快捷方式也会在升级后指向已删旧文件。
Source: "{#StageRoot}\scripts\*"; DestDir: "{app}\scripts"; Excludes: "runtime\node\*"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#StageRoot}\scripts\runtime\node\*"; DestDir: "{app}\scripts\runtime\node"; Flags: ignoreversion recursesubdirs createallsubdirs; Check: ShouldReplaceRuntime

[InstallDelete]
; 包名统一后图标文件名从 workbabby-*.ico 变成 workbabby-cn-*.ico 等；升级覆盖时把旧图标
; 一并清掉，避免 scripts 目录残留旧版本图标（脚本目录里只有产品图标一种 .ico）。
Type: files; Name: "{app}\scripts\*.ico"

[Icons]
Name: "{group}\{#ProductName}"; Filename: "{app}\{#LauncherFile}"; WorkingDir: "{app}"; IconFilename: "{app}\scripts\{#IconFile}"
Name: "{userdesktop}\{#ProductName}"; Filename: "{app}\{#LauncherFile}"; WorkingDir: "{app}"; IconFilename: "{app}\scripts\{#IconFile}"

[Registry]
; 清理旧安装脚本（install-win.ps1 与早期版本）留下的开机启动项，覆盖改名前后两套品牌名。
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "WorkDaddy"; Flags: deletevalue
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "WorkDaddy AI"; Flags: deletevalue
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "CodeDaddy CN"; Flags: deletevalue
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "CodeDaddy"; Flags: deletevalue
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "WorkBabby"; Flags: deletevalue
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "WorkBabby AI"; Flags: deletevalue
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "CodeBabby CN"; Flags: deletevalue
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "CodeBabby"; Flags: deletevalue
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "CodeBabby AI"; Flags: deletevalue

[Run]
Filename: "{app}\{#LauncherFile}"; Description: "{#StartDescription}"; WorkingDir: "{app}"; Flags: nowait postinstall skipifsilent runasoriginaluser; Check: ShouldAutoLaunch
Filename: "{app}\{#LauncherFile}"; Description: "{#StartDescription}"; WorkingDir: "{app}"; Flags: nowait postinstall skipifsilent runascurrentuser; Check: ShouldLaunchElevatedSession

[UninstallRun]
Filename: "{app}\{#LauncherFile}"; Parameters: "--stop-lifecycle --profile ""{#ProfileId}"" --app-dir ""{app}"""; WorkingDir: "{app}"; Flags: runhidden waituntilterminated; RunOnceId: "StopWorkBabbyLifecycle"

[UninstallDelete]
Type: filesandordirs; Name: "{app}"
Type: filesandordirs; Name: "{app}.old"
Type: filesandordirs; Name: "{app}.old-runtime"
Type: filesandordirs; Name: "{app}.old-delta"

[Code]
// 加 WD_ 前缀避开 Inno Setup 6.7+ 内置的同名 Pascal 常量，兼容新旧编译器。
const
  WD_FILE_ATTRIBUTE_DIRECTORY = $10;
  WD_FILE_ATTRIBUTE_REPARSE_POINT = $400;

function CreateHardLink(const lpFileName, lpExistingFileName: string; lpSecurityAttributes: Integer): Boolean;
  external 'CreateHardLinkW@kernel32.dll stdcall';

var
  PreserveExistingLifecycle: Boolean;
  SetupBackupDir: String;
  SetupBackupMade: Boolean;
  SetupBackupMode: String;
  SetupBackupStamp: String;
  SetupUserFiles: TStringList;
  SetupRestoreWarning: Boolean;
  SetupInstallSucceeded: Boolean;
  ElevatedInstallConfirmed: Boolean;
  ElevatedSessionConfirmed: Boolean;
  LegacyInstallDetected: Boolean;
  LegacyInstalledDir: String;
  LegacyRedirectAlreadyShown: Boolean;
  LegacyRedirected: Boolean;
  ClientPage: TInputFileWizardPage;
  ClientSourceLabel: TNewStaticText;
  ClientVersionLabel: TNewStaticText;
  UseDetectedButton: TNewButton;
  DetectedOfficialPath: String;
  SelectedWorkBuddyPath: String;
  SelectedWorkBuddyVersion: String;

function ShouldReplaceRuntime(): Boolean;
begin
  // 已验证的 elevated 生命周期被保留时（错误码 13），旧 daemon 仍持有
  // runtime\node\node.exe 文件锁，跳过替换避免安装中途失败；下次启动时
  // 新版 watchdog 会用验证边界自行接管并替换旧进程。
  Result := not PreserveExistingLifecycle;
end;

function ShouldAutoLaunch(): Boolean;
begin
  Result := not IsAdmin;
end;

function ShouldLaunchElevatedSession(): Boolean;
begin
  Result := ElevatedSessionConfirmed;
end;

// Detection and consent run under the installer's actual token. No UAC request
// or Explorer redispatch: this also works when no original standard user exists.
function RunDesktopSessionHelper(const Mode: String; var ResultCode: Integer): Boolean;
begin
  ExtractTemporaryFile('{#LauncherFile}');
  Result := Exec(ExpandConstant('{tmp}\{#LauncherFile}'),
    Mode + ' --profile "{#ProfileId}"', ExpandConstant('{tmp}'),
    SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

function RunNativeHelper(const Mode: String; var ResultCode: Integer): Boolean;
var
  Parameters: String;
begin
  ExtractTemporaryFile('{#LauncherFile}');
  Parameters := Mode + ' --profile "{#ProfileId}"';
  if ElevatedSessionConfirmed then
  begin
    Result := Exec(ExpandConstant('{tmp}\{#LauncherFile}'), Parameters,
      ExpandConstant('{tmp}'), SW_HIDE, ewWaitUntilTerminated, ResultCode);
    exit;
  end;
  Result := ExecAsOriginalUser(
    ExpandConstant('{tmp}\{#LauncherFile}'),
    Parameters,
    ExpandConstant('{tmp}'),
    SW_HIDE,
    ewWaitUntilTerminated,
    ResultCode
  );
end;

// ===== 旧品牌（WorkDaddy / CodeDaddy，≤ 5.2.0.25）覆盖升级兼容 =====
function LegacyProductName(): String;
begin
  if '{#ProfileId}' = 'codebuddy-cn' then
    Result := 'CodeDaddy CN'
  else if '{#ProfileId}' = 'codebuddy-intl' then
    Result := 'CodeDaddy'
  else if '{#ProfileId}' = 'workbuddy-ai' then
    Result := 'WorkDaddy AI'
  else
    Result := 'WorkDaddy';
end;

function LegacyFileBase(): String;
begin
  if '{#ProfileId}' = 'codebuddy-cn' then
    Result := 'CodeDaddyCN'
  else if '{#ProfileId}' = 'codebuddy-intl' then
    Result := 'CodeDaddy'
  else if '{#ProfileId}' = 'workbuddy-ai' then
    Result := 'WorkDaddyAI'
  else
    Result := 'WorkDaddy';
end;

function LegacyLauncherName(): String;
begin
  Result := LegacyFileBase() + 'Launcher.exe';
end;

function LegacyProfileDataDir(): String;
begin
  Result := ExpandConstant('{userappdata}\WorkDaddy');
  if '{#ProfileId}' = 'workbuddy-ai' then
    Result := Result + '\profiles\workbuddy-ai'
  else if '{#ProfileId}' = 'codebuddy-cn' then
    Result := Result + '\profiles\codebuddy-cn'
  else if '{#ProfileId}' = 'codebuddy-intl' then
    Result := Result + '\profiles\codebuddy-intl';
end;

function TrimTrailingSlash(const Value: String): String;
begin
  Result := Value;
  while (Length(Result) > 0) and ((Result[Length(Result)] = '\') or (Result[Length(Result)] = '/')) do
    Delete(Result, Length(Result), 1);
end;

function UninstallKeyPath(): String;
var
  GuidText: String;
begin
  // /DAppGuid 为兼顾 [Setup] AppId 的花括号转义传入两个左花括号（{{GUID}），
  // ISPP 把 {#AppGuid} 原样展开到 Pascal 字符串仍是两个左花括号；直接拼注册表键
  // 会查到/写到不存在的 `{{GUID}_is1`，导致旧品牌安装检测失败、卸载入口也指向旧
  // unins000.exe。这里在运行期归并成单个左花括号，兼容新旧两种传参。
  GuidText := '{#AppGuid}';
  if (Length(GuidText) > 1) and (GuidText[1] = '{') and (GuidText[2] = '{') then
    Delete(GuidText, 1, 1);
  Result := 'Software\Microsoft\Windows\CurrentVersion\Uninstall\' + GuidText + '_is1';
end;

function DetectLegacyInstall(): Boolean;
var
  UninstallKey, DisplayName, InstallPath, BaseName, OldName: String;
begin
  Result := False;
  LegacyInstalledDir := '';
  UninstallKey := UninstallKeyPath();
  InstallPath := '';
  if not RegQueryStringValue(HKCU, UninstallKey, 'Inno Setup: App Path', InstallPath) then
    RegQueryStringValue(HKCU, UninstallKey, 'InstallLocation', InstallPath);
  if InstallPath = '' then
    exit;
  InstallPath := TrimTrailingSlash(InstallPath);
  OldName := LegacyProductName();
  BaseName := ExtractFileName(InstallPath);
  DisplayName := '';
  RegQueryStringValue(HKCU, UninstallKey, 'DisplayName', DisplayName);
  // 只认旧品牌安装：默认目录名就是旧产品名，或卸载项显示名以旧产品名开头。
  // 改名后的新品牌（含自定义安装目录）继续走 Inno 的常规覆盖升级流程。
  if (CompareText(BaseName, OldName) = 0) or
     ((DisplayName <> '') and (Pos(Lowercase(OldName), Lowercase(DisplayName)) = 1)) then
  begin
    Result := True;
    LegacyInstalledDir := InstallPath;
  end;
end;

function LegacyUsesDefaultDir(): Boolean;
begin
  Result := LegacyInstallDetected and DirExists(LegacyInstalledDir) and
    (CompareText(ExtractFileName(LegacyInstalledDir), LegacyProductName()) = 0);
end;

function LegacyRedirectDir(): String;
begin
  Result := ExpandConstant('{localappdata}\Programs\{#ProductName}');
end;

// 显式 /DIR 参数检测：Inno 内置 /DIR 不区分大小写，既可能写成 /DIR=<路径> 也可能带引号。
// {param:DIR|} 是首选；若该常量对内置 /DIR 不可靠，再直接解析命令行尾部兜底。
function HasExplicitDirParameter(): Boolean;
var
  Tail: String;
  I, Len: Integer;
begin
  Result := Trim(ExpandConstant('{param:DIR|}')) <> '';
  if Result then
    exit;
  Tail := Lowercase(GetCmdTail());
  I := 1;
  Len := Length(Tail);
  while I <= Len do
  begin
    if (I = 1) or (Tail[I - 1] = ' ') or (Tail[I - 1] = #9) then
    begin
      if Copy(Tail, I, 5) = '/dir=' then
      begin
        Result := True;
        exit;
      end;
      if (Copy(Tail, I, 5) = '/dir ') or (Copy(Tail, I, 5) = '/dir' + #9) then
      begin
        Result := True;
        exit;
      end;
    end;
    I := I + 1;
  end;
end;

// 旧版自动更新（v5.2.0.22–v5.2.0.24）先复制备份旧目录，再带 /DIR=<旧目录> 静默调用
// Setup，装完仍在原目录校验并启动新版本。这种静默原地升级不能把默认目录重定向走，
// 否则旧更新脚本找不到新文件会判定失败并回滚。
// 反之，不带 /DIR 的安装（无论交互还是静默）都不应落回旧品牌默认目录：新旧版 AppId
// 相同且 Inno 默认 UsePreviousAppDir=yes，静默安装不带 /DIR 时默认目录同样会沿用上次
// 安装的旧目录，因此不能按 WizardSilent 排除静默安装，只能依据是否显式传入 /DIR。
function ShouldRedirectLegacyDir(): Boolean;
begin
  Result := LegacyUsesDefaultDir() and (not HasExplicitDirParameter()) and
    (CompareText(TrimTrailingSlash(WizardForm.DirEdit.Text), TrimTrailingSlash(LegacyInstalledDir)) = 0);
end;

function StopLegacyLifecycle(var ResultCode: Integer): Boolean;
var
  OldLauncher, Parameters: String;
begin
  Result := False;
  ResultCode := 0;
  if not LegacyInstallDetected then
  begin
    Result := True;
    exit;
  end;
  OldLauncher := LegacyInstalledDir + '\' + LegacyLauncherName();
  if FileExists(OldLauncher) then
  begin
    Parameters := '--stop-lifecycle --profile "{#ProfileId}" --app-dir "' + LegacyInstalledDir + '"';
    if ElevatedSessionConfirmed then
      Result := Exec(OldLauncher, Parameters, LegacyInstalledDir, SW_HIDE, ewWaitUntilTerminated, ResultCode)
    else
      Result := ExecAsOriginalUser(OldLauncher, Parameters, LegacyInstalledDir, SW_HIDE, ewWaitUntilTerminated, ResultCode);
    exit;
  end;
  // 旧启动器缺失时用新 helper，显式指定旧数据目录与旧启动器文件名。
  Parameters := '--stop-lifecycle --app-dir "' + LegacyInstalledDir + '"' +
    ' --stop-data-dir "' + LegacyProfileDataDir() + '"' +
    ' --stop-launcher-name "' + LegacyLauncherName() + '"';
  Result := RunNativeHelper(Parameters, ResultCode);
end;

function InitializeSetup(): Boolean;
begin
  Result := True;
  LegacyRedirectAlreadyShown := False;
  LegacyRedirected := False;
  LegacyInstallDetected := DetectLegacyInstall();
  if LegacyInstallDetected then
    Log('检测到旧品牌安装目录: ' + LegacyInstalledDir);
end;

function ExpectedClientDisplayName(): String;
begin
  if '{#ProfileId}' = 'codebuddy-cn' then
    Result := 'WorkBuddy Code CN'
  else if '{#ProfileId}' = 'codebuddy-intl' then
    Result := 'WorkBuddy Code'
  else if '{#ProfileId}' = 'workbuddy-ai' then
    Result := 'WorkBuddy AI'
  else
    Result := 'WorkBuddy';
end;

function ExpectedClientExecutableName(): String;
begin
  if '{#ProfileId}' = 'codebuddy-cn' then
    Result := 'WorkBuddy Code CN.exe'
  else if '{#ProfileId}' = 'codebuddy-intl' then
    Result := 'WorkBuddy Code.exe'
  else if '{#ProfileId}' = 'workbuddy-ai' then
    Result := 'WorkBuddyAI.exe'
  else
    Result := 'WorkBuddy.exe';
end;

function ClientExecutableCount(): Integer;
begin
  if '{#ProfileId}' = 'codebuddy-cn' then
    Result := 3
  else if '{#ProfileId}' = 'codebuddy-intl' then
    Result := 2
  else
    Result := 1;
end;

function ClientExecutableByIndex(Index: Integer): String;
begin
  if '{#ProfileId}' = 'codebuddy-cn' then
  begin
    if Index = 0 then
      Result := 'WorkBuddy Code CN.exe'
    else if Index = 1 then
      Result := 'CodeBuddy CN.exe'
    else
      Result := 'CodeBuddy.exe';
  end
  else if '{#ProfileId}' = 'codebuddy-intl' then
  begin
    if Index = 0 then
      Result := 'WorkBuddy Code.exe'
    else
      Result := 'CodeBuddy.exe';
  end
  else
    Result := ExpectedClientExecutableName();
end;

function ClientExecutableNameMatches(const Candidate: String): Boolean;
var
  Name: String;
  Index: Integer;
begin
  Name := ExtractFileName(Candidate);
  Result := False;
  for Index := 0 to ClientExecutableCount() - 1 do
  begin
    if CompareText(Name, ClientExecutableByIndex(Index)) = 0 then
    begin
      Result := True;
      exit;
    end;
  end;
end;

function UsableClientFile(const Candidate: String): Boolean;
begin
  Result := (Candidate <> '') and FileExists(Candidate) and
    (CompareText(ExtractFileExt(Candidate), '.exe') = 0);
end;

function SelectedClientFile(const Candidate: String): Boolean;
begin
  Result := UsableClientFile(Candidate);
  if Result and (Pos('codebuddy', Lowercase('{#ProfileId}')) = 1) then
    Result := ClientExecutableNameMatches(Candidate);
end;

function OfficialClientFile(const Candidate: String): Boolean;
begin
  Result := UsableClientFile(Candidate) and
    ClientExecutableNameMatches(Candidate);
end;

function NextVersionComponent(const Version: String; var Offset: Integer): Integer;
var
  StartAt: Integer;
  SeparatorAt: Integer;
  Remaining: String;
begin
  if Offset > Length(Version) then
  begin
    Result := 0;
    exit;
  end;
  StartAt := Offset;
  Remaining := Copy(Version, StartAt, Length(Version) - StartAt + 1);
  SeparatorAt := Pos('.', Remaining);
  if SeparatorAt = 0 then
  begin
    Result := StrToIntDef(Remaining, 0);
    Offset := Length(Version) + 1;
  end
  else
  begin
    Result := StrToIntDef(Copy(Remaining, 1, SeparatorAt - 1), 0);
    Offset := StartAt + SeparatorAt;
  end;
end;

function CompareVersionStrings(const LeftVersion: String; const RightVersion: String): Integer;
var
  Index: Integer;
  LeftOffset: Integer;
  RightOffset: Integer;
  LeftPart: Integer;
  RightPart: Integer;
begin
  LeftOffset := 1;
  RightOffset := 1;
  Result := 0;
  for Index := 0 to 3 do
  begin
    LeftPart := NextVersionComponent(LeftVersion, LeftOffset);
    RightPart := NextVersionComponent(RightVersion, RightOffset);
    if LeftPart > RightPart then
    begin
      Result := 1;
      exit;
    end;
    if LeftPart < RightPart then
    begin
      Result := -1;
      exit;
    end;
  end;
end;

function CompareClientFileVersions(const LeftPath: String; const RightPath: String): Integer;
var
  LeftVersion: String;
  RightVersion: String;
begin
  LeftVersion := '';
  RightVersion := '';
  GetVersionNumbersString(LeftPath, LeftVersion);
  GetVersionNumbersString(RightPath, RightVersion);
  Result := CompareVersionStrings(LeftVersion, RightVersion);
end;

procedure ConsiderClientCandidate(const Candidate: String; var BestCandidate: String);
begin
  if not OfficialClientFile(Candidate) then
    exit;
  Log(Format('WorkBabby installer candidate: %s (version comparison target: %s)', [Candidate, BestCandidate]));
  if (BestCandidate = '') or
    (CompareClientFileVersions(Candidate, BestCandidate) > 0) then
    BestCandidate := Candidate;
end;

procedure ConsiderClientDirectory(const Directory: String; var BestCandidate: String);
var
  Index: Integer;
begin
  for Index := 0 to ClientExecutableCount() - 1 do
    ConsiderClientCandidate(AddBackslash(Directory) + ClientExecutableByIndex(Index), BestCandidate);
end;

function ExecutableFromDisplayIcon(const DisplayIcon: String): String;
var
  Value: String;
  Marker: Integer;
  Index: Integer;
begin
  Result := '';
  Value := Trim(DisplayIcon);
  if Value = '' then
    exit;
  if Value[1] = '"' then
  begin
    Delete(Value, 1, 1);
    Marker := Pos('"', Value);
    if Marker > 0 then
      Value := Copy(Value, 1, Marker - 1);
  end;
  Value := Trim(Value);
  Marker := 0;
  for Index := Length(Value) downto 1 do
  begin
    if Value[Index] = ',' then
    begin
      Marker := Index;
      break;
    end;
  end;
  if (Marker > 0) and
    (CompareText(ExtractFileExt(Copy(Value, 1, Marker - 1)), '.exe') = 0) then
    Value := Copy(Value, 1, Marker - 1);
  Result := Trim(Value);
end;

procedure ConsiderUninstallClients(const RootKey: Integer; const BaseKey: String;
  var BestCandidate: String);
var
  Names: TArrayOfString;
  Index: Integer;
  NameIndex: Integer;
  Key: String;
  Value: String;
  Candidate: String;
begin
  if not RegGetSubkeyNames(RootKey, BaseKey, Names) then
  begin
    Log(Format('WorkBabby installer could not enumerate uninstall root %d', [RootKey]));
    exit;
  end;
  Log(Format('WorkBabby installer scanning uninstall root %d (%d entries)', [RootKey, GetArrayLength(Names)]));
  for Index := 0 to GetArrayLength(Names) - 1 do
  begin
    Key := BaseKey + '\' + Names[Index];
    Candidate := '';
    if RegQueryStringValue(RootKey, Key, 'DisplayIcon', Value) then
    begin
      Candidate := ExecutableFromDisplayIcon(Value);
      if Candidate <> '' then
        Log('WorkBabby installer parsed uninstall DisplayIcon: ' + Candidate);
    end;
    if not OfficialClientFile(Candidate) then
    begin
      Candidate := '';
      if RegQueryStringValue(RootKey, Key, 'InstallLocation', Value) then
      begin
        for NameIndex := 0 to ClientExecutableCount() - 1 do
        begin
          if UsableClientFile(AddBackslash(Trim(Value)) + ClientExecutableByIndex(NameIndex)) then
          begin
            Candidate := AddBackslash(Trim(Value)) + ClientExecutableByIndex(NameIndex);
            break;
          end;
        end;
      end;
    end;
    ConsiderClientCandidate(Candidate, BestCandidate);
  end;
end;

function ReadSavedClient(var Binary: String; var Version: String;
  var ClientType: String): Boolean;
var
  ResultCode: Integer;
  InfoFile: String;
  Lines: TArrayOfString;
begin
  Result := False;
  InfoFile := ExpandConstant('{tmp}\workbuddy-target-info.txt');
  DeleteFile(InfoFile);
  if not RunNativeHelper('--target-info --output "' + InfoFile + '"', ResultCode) then
    exit;
  if (ResultCode <> 0) or (not LoadStringsFromFile(InfoFile, Lines)) or
    (GetArrayLength(Lines) < 1) then
    exit;
  Binary := Trim(Lines[0]);
  if GetArrayLength(Lines) > 1 then
    Version := Trim(Lines[1])
  else
    Version := '';
  if GetArrayLength(Lines) > 2 then
    ClientType := Trim(Lines[2])
  else
    ClientType := '';
  { Keep a missing saved path visible so an update cannot silently switch an
    enterprise user back to the official client. The page will require them
    to browse to the new location before installation continues. }
  Result := Binary <> '';
end;

function DetectOfficialClient(var Binary: String): Boolean;
var
  Name: String;
  Key: String;
  Value: String;
  Candidate: String;
  NameIndex: Integer;
begin
  Result := False;
  Candidate := '';

  ConsiderUninstallClients(HKCU,
    'Software\Microsoft\Windows\CurrentVersion\Uninstall', Candidate);
  if IsWin64 then
    ConsiderUninstallClients(HKLM64,
      'Software\Microsoft\Windows\CurrentVersion\Uninstall', Candidate);
  ConsiderUninstallClients(HKLM32,
    'Software\Microsoft\Windows\CurrentVersion\Uninstall', Candidate);

  for NameIndex := 0 to ClientExecutableCount() - 1 do
  begin
    Name := ClientExecutableByIndex(NameIndex);
    Key := 'Software\Microsoft\Windows\CurrentVersion\App Paths\' + Name;
    if RegQueryStringValue(HKCU, Key, '', Value) then
      ConsiderClientCandidate(Value, Candidate);
    if IsWin64 and RegQueryStringValue(HKLM64, Key, '', Value) then
      ConsiderClientCandidate(Value, Candidate);
    if RegQueryStringValue(HKLM32, Key, '', Value) then
      ConsiderClientCandidate(Value, Candidate);
  end;

  if '{#ProfileId}' = 'codebuddy-cn' then
  begin
    ConsiderClientDirectory(ExpandConstant('{localappdata}\Programs\WorkBuddy Code CN'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{localappdata}\WorkBuddy Code CN'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{pf}\WorkBuddy Code CN'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{pf32}\WorkBuddy Code CN'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{userappdata}\WorkBuddy Code CN'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{localappdata}\Programs\CodeBuddy CN'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{localappdata}\CodeBuddy CN'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{pf}\CodeBuddy CN'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{pf32}\CodeBuddy CN'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{userappdata}\CodeBuddy CN'), Candidate);
  end
  else if '{#ProfileId}' = 'codebuddy-intl' then
  begin
    ConsiderClientDirectory(ExpandConstant('{localappdata}\Programs\WorkBuddy Code'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{localappdata}\WorkBuddy Code'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{pf}\WorkBuddy Code'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{pf32}\WorkBuddy Code'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{userappdata}\WorkBuddy Code'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{localappdata}\Programs\CodeBuddy'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{localappdata}\CodeBuddy'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{pf}\CodeBuddy'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{pf32}\CodeBuddy'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{userappdata}\CodeBuddy'), Candidate);
  end
  else if '{#ProfileId}' = 'workbuddy-ai' then
  begin
    ConsiderClientDirectory(ExpandConstant('{localappdata}\Programs\WorkBuddyAI'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{localappdata}\Programs\WorkBuddy AI'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{pf}\WorkBuddyAI'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{pf}\WorkBuddy AI'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{pf32}\WorkBuddyAI'), Candidate);
  end
  else
  begin
    ConsiderClientDirectory(ExpandConstant('{localappdata}\Programs\WorkBuddy'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{localappdata}\WorkBuddy'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{pf}\WorkBuddy'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{pf32}\WorkBuddy'), Candidate);
    ConsiderClientDirectory(ExpandConstant('{userappdata}\WorkBuddy'), Candidate);
  end;

  Binary := Candidate;
  Result := Binary <> '';
  if Result then
    Log('WorkBabby installer selected official client: ' + Binary)
  else
    Log('WorkBabby installer did not find an official client for ' + ExpectedClientDisplayName());
end;

function PreferDetectedOfficialClient(const SavedPath: String;
  const SavedClientType: String; const DetectedPath: String): Boolean;
begin
  Result := False;
  if (CompareText(SavedClientType, 'official') <> 0) or
    (not OfficialClientFile(DetectedPath)) then
    exit;
  Result := (not UsableClientFile(SavedPath)) or
    (CompareClientFileVersions(DetectedPath, SavedPath) > 0);
end;

procedure UpdateClientDetails();
var
  Candidate: String;
begin
  Candidate := Trim(ClientPage.Values[0]);
  SelectedWorkBuddyVersion := '';
  if UsableClientFile(Candidate) and GetVersionNumbersString(Candidate, SelectedWorkBuddyVersion) then
    ClientVersionLabel.Caption := '检测到版本：' + SelectedWorkBuddyVersion
  else if Candidate = '' then
    ClientVersionLabel.Caption := '尚未选择客户端'
  else if not FileExists(Candidate) then
    ClientVersionLabel.Caption := '未找到这个文件'
  else
    ClientVersionLabel.Caption := '无法读取版本，安装时仍会保存所选路径';
end;

procedure ClientPathChanged(Sender: TObject);
begin
  UpdateClientDetails();
end;

procedure UseDetectedClient(Sender: TObject);
begin
  ClientPage.Values[0] := DetectedOfficialPath;
  ClientSourceLabel.Caption := '已使用自动识别出的官方客户端。';
  UpdateClientDetails();
end;

function ValidateClientSelection(const ShowError: Boolean): Boolean;
begin
  SelectedWorkBuddyPath := Trim(ClientPage.Values[0]);
  Result := SelectedClientFile(SelectedWorkBuddyPath);
  { 静默安装不允许任何模态交互：ShowError 仅在非静默向导页生效。 }
  if (not Result) and ShowError and (not WizardSilent) then
    MsgBox('请选择要连接的 ' + ExpectedClientDisplayName() + ' .exe 主程序。', mbError, MB_OK);
  if Result then
    UpdateClientDetails();
end;

procedure InitializeWizard();
var
  DetectedPath: String;
  DetectedVersion: String;
  SavedClientType: String;
  HasSavedClient: Boolean;
  HasOfficialClient: Boolean;
begin
  ClientPage := CreateInputFilePage(
    wpSelectDir,
    ExpectedClientDisplayName() + ' 客户端',
    '确认 {#ProductName} 要连接的客户端',
    '安装程序会自动识别客户端。企业专享版或其他安装位置可以点击“浏览”修改。'
  );
  ClientPage.Add(ExpectedClientDisplayName() + ' 主程序：', '可执行文件 (*.exe)|*.exe|所有文件 (*.*)|*.*', '.exe');

  ClientSourceLabel := TNewStaticText.Create(ClientPage);
  ClientSourceLabel.Parent := ClientPage.Surface;
  ClientSourceLabel.Left := 0;
  ClientSourceLabel.Top := ClientPage.Edits[0].Top + ClientPage.Edits[0].Height + ScaleY(12);
  ClientSourceLabel.Width := ClientPage.SurfaceWidth;
  ClientSourceLabel.Height := ScaleY(18);
  ClientSourceLabel.AutoSize := False;

  ClientVersionLabel := TNewStaticText.Create(ClientPage);
  ClientVersionLabel.Parent := ClientPage.Surface;
  ClientVersionLabel.Left := 0;
  ClientVersionLabel.Top := ClientSourceLabel.Top + ScaleY(24);
  ClientVersionLabel.Width := ClientPage.SurfaceWidth;
  ClientVersionLabel.Height := ScaleY(18);
  ClientVersionLabel.AutoSize := False;

  UseDetectedButton := TNewButton.Create(ClientPage);
  UseDetectedButton.Parent := ClientPage.Surface;
  UseDetectedButton.Left := 0;
  UseDetectedButton.Top := ClientVersionLabel.Top + ScaleY(26);
  UseDetectedButton.Width := ScaleX(126);
  UseDetectedButton.Height := ScaleY(26);
  UseDetectedButton.Caption := '使用自动识别路径';
  UseDetectedButton.OnClick := @UseDetectedClient;
  UseDetectedButton.Visible := False;

  DetectedPath := '';
  DetectedVersion := '';
  SavedClientType := '';
  DetectedOfficialPath := '';
  HasSavedClient := ReadSavedClient(DetectedPath, DetectedVersion, SavedClientType);
  HasOfficialClient := DetectOfficialClient(DetectedOfficialPath);
  if HasSavedClient and
    (CompareText(SavedClientType, 'enterprise') = 0) then
  begin
    ClientSourceLabel.Caption := '已保留上次安装选择，可直接继续或修改。';
    UseDetectedButton.Visible := HasOfficialClient and
      (CompareText(DetectedPath, DetectedOfficialPath) <> 0);
  end
  else if HasOfficialClient and
    ((not HasSavedClient) or PreferDetectedOfficialClient(
      DetectedPath, SavedClientType, DetectedOfficialPath)) then
  begin
    DetectedPath := DetectedOfficialPath;
    if HasSavedClient then
      ClientSourceLabel.Caption := '检测到更新的官方客户端，已自动使用新路径。'
    else
      ClientSourceLabel.Caption := '已自动识别官方客户端，可直接继续或修改。';
  end
  else if HasSavedClient then
  begin
    ClientSourceLabel.Caption := '已保留上次安装选择，可直接继续或修改。';
    UseDetectedButton.Visible := HasOfficialClient and
      (CompareText(DetectedPath, DetectedOfficialPath) <> 0);
  end
  else
    ClientSourceLabel.Caption := '未自动找到客户端，请点击“浏览”选择。';
  ClientPage.Values[0] := DetectedPath;
  ClientPage.Edits[0].OnChange := @ClientPathChanged;
  UpdateClientDetails();
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if (CurPageID = wpSelectDir) and ShouldRedirectLegacyDir() then
  begin
    WizardForm.DirEdit.Text := LegacyRedirectDir();
    LegacyRedirected := True;
  end;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if CurPageID = ClientPage.ID then
    Result := ValidateClientSelection(True);
end;

function SaveSelectedClient(): Boolean;
var
  NodePath: String;
  ScriptPath: String;
  DataDir: String;
  Parameters: String;
  ResultCode: Integer;
begin
  Result := False;
  { CodeBuddy has a fixed native profile path and does not use the
    WorkBuddy enterprise-target configuration file. The selected executable
    is still used for lifecycle checks during this install. }
  if Pos('codebuddy', Lowercase('{#ProfileId}')) = 1 then
  begin
    Result := True;
    exit;
  end;
  NodePath := ExpandConstant('{app}\scripts\runtime\node\node.exe');
  ScriptPath := ExpandConstant('{app}\scripts\workbuddy-target.js');
  DataDir := ExpandConstant('{userappdata}\WorkBabby');
  if '{#ProfileId}' = 'workbuddy-ai' then
    DataDir := DataDir + '\profiles\workbuddy-ai';
  Parameters := '"' + ScriptPath + '" --configure --profile "{#ProfileId}"' +
    ' --binary "' + SelectedWorkBuddyPath + '" --version "' + SelectedWorkBuddyVersion + '"' +
    ' --data-dir "' + DataDir + '"';
  if ElevatedSessionConfirmed then
  begin
    if not Exec(NodePath, Parameters, ExpandConstant('{app}\scripts'), SW_HIDE,
      ewWaitUntilTerminated, ResultCode) then
      exit;
  end
  else if not ExecAsOriginalUser(NodePath, Parameters, ExpandConstant('{app}\scripts'), SW_HIDE,
    ewWaitUntilTerminated, ResultCode) then
    exit;
  Result := ResultCode = 0;
end;

function UninstallerDisplayName(): String;
begin
  // 用户可见的卸载入口名：直观且不带 Inno 的 unins000 序号。
  Result := '卸载 ' + '{#ProductName}';
end;

function RenamedUninstallerPath(): String;
begin
  Result := ExpandConstant('{app}\') + UninstallerDisplayName() + '.exe';
end;

procedure CreateUninstallShortcut(const TargetPath: String);
var
  Shell: Variant;
  Shortcut: Variant;
  IconFile: String;
  GroupDir: String;
begin
  // 只在开始菜单创建“卸载 …”入口（卸载入口不进桌面，避免打扰用户）。
  Shell := CreateOleObject('WScript.Shell');
  IconFile := ExpandConstant('{app}\scripts\{#IconFile}');
  GroupDir := ExpandConstant('{group}');
  if GroupDir <> '' then
  begin
    Shortcut := Shell.CreateShortCut(GroupDir + '\' + UninstallerDisplayName() + '.lnk');
    Shortcut.TargetPath := TargetPath;
    Shortcut.Description := UninstallerDisplayName() + ' - ' + '{#AppVersion}';
    if FileExists(IconFile) then
      Shortcut.IconLocation := IconFile + ',0';
    Shortcut.Save();
  end;
end;

procedure RenameUninstallerAndFixEntries();
var
  OldPath, NewPath, OldDat, NewDat, UninstallKey: String;
begin
  OldPath := ExpandConstant('{app}\unins000.exe');
  NewPath := RenamedUninstallerPath();
  if FileExists(NewPath) then
    DeleteFile(NewPath);
  if not FileExists(OldPath) then
    exit;
  if RenameFile(OldPath, NewPath) then
  begin
    // Inno 卸载器按自身 exe 文件名推导同名的 .dat（卸载配置/日志）；
    // 只改 exe 不改 dat 会报“xxxx.dat 不存在，无法卸载”，必须一起改名。
    OldDat := ExpandConstant('{app}\unins000.dat');
    NewDat := ChangeFileExt(NewPath, '.dat');
    if FileExists(OldDat) and not FileExists(NewDat) then
      RenameFile(OldDat, NewDat);
    UninstallKey := UninstallKeyPath();
    // 同步“应用和功能”的卸载入口，避免指向已改名的旧路径。
    RegWriteStringValue(HKCU, UninstallKey, 'UninstallString', '"' + NewPath + '"');
    RegWriteStringValue(HKCU, UninstallKey, 'QuietUninstallString', '"' + NewPath + '" /SILENT');
    CreateUninstallShortcut(NewPath);
  end;
end;

function IsAllDigits(const Value: String): Boolean;
var
  I: Integer;
begin
  Result := Length(Value) > 0;
  for I := 1 to Length(Value) do
    if (Value[I] < '0') or (Value[I] > '9') then
    begin
      Result := False;
      exit;
    end;
end;

function EnsureDirTree(const DirPath: String): Boolean;
var
  ParentPath: String;
begin
  if DirExists(DirPath) then
  begin
    Result := True;
    exit;
  end;
  ParentPath := ExtractFileDir(DirPath);
  if (ParentPath <> '') and (ParentPath <> DirPath) then
    if not EnsureDirTree(ParentPath) then
    begin
      Result := False;
      exit;
    end;
  Result := CreateDir(DirPath) or DirExists(DirPath);
end;

function IsLegacyManagedFile(const Lower: String): Boolean;
var
  OldBase: String;
begin
  OldBase := Uppercase(LegacyFileBase());
  Result :=
    (Lower = Uppercase(LegacyLauncherName())) or
    (Lower = 'START-' + OldBase + '.CMD') or
    (Lower = 'STOP-' + OldBase + '.CMD') or
    (Lower = OldBase + '.PORTABLE') or
    (Lower = 'NOTICE') or (Lower = 'LICENSE') or (Lower = 'LICENSE.AGPL-3.0.TXT') or
    (Lower = Uppercase('卸载 ' + LegacyProductName() + '.EXE')) or
    (Lower = Uppercase('卸载 ' + LegacyProductName() + '.DAT'));
end;

function IsInstallerManagedFile(const RelPath: String): Boolean;
var
  Lower: String;
begin
  Lower := Uppercase(RelPath);
  Result :=
    (Lower = 'UNINS000.EXE') or (Lower = 'UNINS000.DAT') or
    (Lower = Uppercase(UninstallerDisplayName() + '.EXE')) or
    (Lower = Uppercase(UninstallerDisplayName() + '.DAT')) or
    (Copy(Lower, 1, 8) = 'SCRIPTS\') or
    IsLegacyManagedFile(Lower);
end;

procedure CollectAppFiles(const RootDir, RelativeDir, Prefix: String; Files: TStringList);
var
  FindRec: TFindRec;
  SearchPath, RelPath: String;
begin
  SearchPath := RootDir;
  if RelativeDir <> '' then
    SearchPath := SearchPath + '\' + RelativeDir;
  if not FindFirst(SearchPath + '\*', FindRec) then
    exit;
  try
    repeat
      if (FindRec.Name = '.') or (FindRec.Name = '..') then
        continue;
      if (FindRec.Attributes and WD_FILE_ATTRIBUTE_REPARSE_POINT) <> 0 then
      begin
        Log('跳过重解析点: ' + RelativeDir + '\' + FindRec.Name);
        continue;
      end;
      RelPath := Prefix + FindRec.Name;
      if (FindRec.Attributes and WD_FILE_ATTRIBUTE_DIRECTORY) <> 0 then
        CollectAppFiles(RootDir, RelPath, RelPath + '\', Files)
      else if not IsInstallerManagedFile(RelPath) then
        Files.Add(RelPath);
    until not FindNext(FindRec);
  finally
    FindClose(FindRec);
  end;
end;

function CreateHardlinkTree(const SourceDir, DestDir: String): Boolean;
var
  FindRec: TFindRec;
  Name, SrcPath, DestPath: String;
begin
  Result := False;
  if not EnsureDirTree(DestDir) then
    exit;
  if not FindFirst(SourceDir + '\*', FindRec) then
  begin
    Result := True;
    exit;
  end;
  try
    repeat
      Name := FindRec.Name;
      if (Name = '.') or (Name = '..') then
        continue;
      if (FindRec.Attributes and WD_FILE_ATTRIBUTE_REPARSE_POINT) <> 0 then
      begin
        Log('硬链接快照跳过重解析点: ' + Name);
        continue;
      end;
      SrcPath := SourceDir + '\' + Name;
      DestPath := DestDir + '\' + Name;
      if (FindRec.Attributes and WD_FILE_ATTRIBUTE_DIRECTORY) <> 0 then
      begin
        if not CreateHardlinkTree(SrcPath, DestPath) then
          exit;
      end
      else if not CreateHardLink(DestPath, SrcPath, 0) then
      begin
        Log('创建硬链接失败: ' + SrcPath + ' -> ' + DestPath);
        exit;
      end;
    until not FindNext(FindRec);
    Result := True;
  finally
    FindClose(FindRec);
  end;
end;

procedure RestoreUserFiles();
var
  PostFiles: TStringList;
  AppDir, RelPath, SrcPath, DestPath: String;
  I: Integer;
begin
  if (SetupBackupDir = '') or (SetupUserFiles = nil) then
    exit;
  AppDir := ExpandConstant('{app}');
  PostFiles := TStringList.Create();
  try
    CollectAppFiles(AppDir, '', '', PostFiles);
    for I := 0 to SetupUserFiles.Count - 1 do
    begin
      RelPath := SetupUserFiles.Strings[I];
      if PostFiles.IndexOf(RelPath) >= 0 then
        continue;
      SrcPath := SetupBackupDir + '\' + RelPath;
      DestPath := AppDir + '\' + RelPath;
      if (not FileExists(SrcPath)) or (not EnsureDirTree(ExtractFileDir(DestPath))) or
         (not FileCopy(SrcPath, DestPath, False)) then
      begin
        SetupRestoreWarning := True;
        Log('回拷用户文件失败: ' + RelPath);
      end
      else
        Log('已回拷用户文件: ' + RelPath);
    end;
  finally
    PostFiles.Free();
  end;
  if SetupRestoreWarning then
  begin
    Log('用户文件回拷存在失败 保留回滚点: ' + SetupBackupDir);
    if not WizardSilent then
      MsgBox('部分用户自有文件未能回拷到新目录 原版本回滚点已保留 可手动从中找回 ' + SetupBackupDir, mbError, MB_OK);
  end;
end;

procedure PruneSetupBackups();
var
  FindRec: TFindRec;
  ParentDir, AppBase, Prefix, Name, Stamp, Tail, Target: String;
  Attempt, TailPos: Integer;
  Deleted, TailValid: Boolean;
begin
  // ssPostInstall 早于 [Run] 与健康验证，因此只清严格早于当前回滚点的旧备份，
  // 不盲删当前回滚点；健康确认后的释放由 apply-update.ps1 / 清理模块负责。
  if (SetupBackupDir = '') or (SetupBackupStamp = '') then
    exit;
  ParentDir := ExtractFileDir(SetupBackupDir);
  AppBase := ExtractFileName(ExpandConstant('{app}'));
  Prefix := AppBase + '.setup-backup-';
  if FindFirst(ParentDir + '\' + Prefix + '*', FindRec) then
  begin
    try
      repeat
        Name := FindRec.Name;
        if (FindRec.Attributes and WD_FILE_ATTRIBUTE_DIRECTORY) = 0 then
          continue;
        if (FindRec.Attributes and WD_FILE_ATTRIBUTE_REPARSE_POINT) <> 0 then
          continue;
        if Uppercase(Name) = Uppercase(ExtractFileName(SetupBackupDir)) then
          continue;
        if Uppercase(Copy(Name, 1, Length(Prefix))) <> Uppercase(Prefix) then
          continue;
        Stamp := Copy(Name, Length(Prefix) + 1, 14);
        if (Length(Stamp) <> 14) or (not IsAllDigits(Stamp)) then
          continue;
        if Stamp >= SetupBackupStamp then
          continue;
        Tail := Copy(Name, Length(Prefix) + 15, Length(Name));
        TailPos := 1;
        TailValid := True;
        while TailPos <= Length(Tail) do
        begin
          if Copy(Tail, TailPos, 4) <> '-new' then
          begin
            TailValid := False;
            break;
          end;
          TailPos := TailPos + 4;
        end;
        if not TailValid then
          continue;
        Target := ParentDir + '\' + Name;
        Deleted := False;
        for Attempt := 1 to 3 do
        begin
          if DelTree(Target, True, True, True) then
          begin
            Deleted := True;
            Log('已清理旧回滚点: ' + Target);
            break;
          end;
          Sleep(300);
        end;
        if not Deleted then
          Log('清理旧回滚点失败 已保留: ' + Target);
      until not FindNext(FindRec);
    finally
      FindClose(FindRec);
    end;
  end;
end;

// 安装文件铺好后、写客户端选择配置之前，先把旧品牌数据目录迁移/补齐到 WorkBabby。
// 失败不阻断安装：新 daemon 首次启动会再次执行同一份迁移（scripts/data-dir-migration.js）。
procedure MigrateLegacyBrandDataDir();
var
  NodePath, ScriptPath, Parameters: String;
  ResultCode: Integer;
begin
  NodePath := ExpandConstant('{app}\scripts\runtime\node\node.exe');
  ScriptPath := ExpandConstant('{app}\scripts\data-dir-migration.js');
  if (not FileExists(NodePath)) or (not FileExists(ScriptPath)) then
  begin
    Log('缺少数据目录迁移脚本 跳过预迁移');
    exit;
  end;
  Parameters := '"' + ScriptPath + '"';
  ResultCode := 0;
  if ElevatedSessionConfirmed then
  begin
    if not Exec(NodePath, Parameters, ExpandConstant('{app}\scripts'), SW_HIDE, ewWaitUntilTerminated, ResultCode) then
      ResultCode := -1;
  end
  else if not ExecAsOriginalUser(NodePath, Parameters, ExpandConstant('{app}\scripts'), SW_HIDE, ewWaitUntilTerminated, ResultCode) then
    ResultCode := -1;
  Log('旧品牌数据目录迁移预检 code=' + IntToStr(ResultCode));
end;

procedure DeleteLegacyFileIfExists(const FileName: String);
begin
  if FileExists(FileName) then
  begin
    if DeleteFile(FileName) then
      Log('已清理旧版文件: ' + FileName)
    else
      Log('清理旧版文件失败: ' + FileName);
  end;
end;

procedure CleanupMalformedUninstallKey();
var
  BadKey, GuidText: String;
begin
  // 旧版（≤ 5.2.0.25）也受 {#AppGuid} 双花括号问题影响：卸载入口被写进畸形键
  // `{{GUID}_is1`，控制面板会出现一条空名残留项，真实键的 UninstallString 仍指向
  // 改名后已不存在的 unins000.exe。升级到 5.2.0.26 时清掉这个畸形残留键。
  GuidText := '{#AppGuid}';
  if (Length(GuidText) > 1) and (GuidText[1] = '{') and (GuidText[2] = '{') then
    Delete(GuidText, 1, 1);
  BadKey := 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{' + GuidText + '_is1';
  if RegKeyExists(HKCU, BadKey) then
  begin
    if RegDeleteKeyIncludingSubkeys(HKCU, BadKey) then
      Log('已清理旧版残留的畸形卸载键: ' + BadKey)
    else
      Log('清理畸形卸载键失败: ' + BadKey);
  end;
end;

procedure CleanupLegacyShortcuts();
var
  OldName, GroupDir: String;
begin
  if not LegacyInstallDetected then
    exit;
  OldName := LegacyProductName();
  DeleteLegacyFileIfExists(ExpandConstant('{userdesktop}\') + OldName + '.lnk');
  GroupDir := ExpandConstant('{userprograms}\') + OldName;
  DeleteLegacyFileIfExists(GroupDir + '\' + OldName + '.lnk');
  DeleteLegacyFileIfExists(GroupDir + '\卸载 ' + OldName + '.lnk');
  if DirExists(GroupDir) then
  begin
    if RemoveDir(GroupDir) then
      Log('已移除旧版开始菜单分组: ' + GroupDir)
    else
      Log('旧版开始菜单分组仍有其它文件 保留: ' + GroupDir);
  end;
end;

procedure CleanupLegacyInstallDir();
var
  OldDir, OldBase, OldName: String;
  Attempt: Integer;
  Removed: Boolean;
begin
  if not LegacyInstallDetected then
    exit;
  OldDir := TrimTrailingSlash(LegacyInstalledDir);
  if CompareText(OldDir, TrimTrailingSlash(ExpandConstant('{app}'))) = 0 then
  begin
    // 静默 /DIR=<旧目录> 原地升级：新旧文件同处 {app}，不能删目录、scripts、卸载器
    // 与用户文件，只清理旧品牌专属的文件名（与新版文件不同名，不会误删新装文件）。
    // NOTICE/LICENSE/LICENSE.AGPL-3.0.txt 新版本同名写入，保留不删。
    OldBase := LegacyFileBase();
    OldName := LegacyProductName();
    DeleteLegacyFileIfExists(OldDir + '\' + LegacyLauncherName());
    DeleteLegacyFileIfExists(OldDir + '\Start-' + OldBase + '.cmd');
    DeleteLegacyFileIfExists(OldDir + '\Stop-' + OldBase + '.cmd');
    DeleteLegacyFileIfExists(OldDir + '\' + OldBase + '.portable');
    DeleteLegacyFileIfExists(OldDir + '\卸载 ' + OldName + '.exe');
    DeleteLegacyFileIfExists(OldDir + '\卸载 ' + OldName + '.dat');
    DeleteLegacyFileIfExists(OldDir + '\scripts\' + OldBase + '.ico');
    Log('原地升级目录不删除 scripts 与卸载器 仅清理旧品牌专属文件: ' + OldDir);
    exit;
  end;
  // 只清理默认安装根下的旧品牌目录；自定义安装目录保留，避免误删用户文件。
  if Pos(Lowercase(TrimTrailingSlash(ExpandConstant('{localappdata}\Programs')) + '\'), Lowercase(OldDir) + '\') <> 1 then
  begin
    Log('旧安装目录不在默认安装根 保留不删: ' + OldDir);
    exit;
  end;
  OldBase := LegacyFileBase();
  if DirExists(OldDir + '\scripts') then
  begin
    if DelTree(OldDir + '\scripts', True, True, True) then
      Log('已清理旧安装目录脚本: ' + OldDir + '\scripts');
  end;
  DeleteLegacyFileIfExists(OldDir + '\' + LegacyLauncherName());
  DeleteLegacyFileIfExists(OldDir + '\Start-' + OldBase + '.cmd');
  DeleteLegacyFileIfExists(OldDir + '\Stop-' + OldBase + '.cmd');
  DeleteLegacyFileIfExists(OldDir + '\' + OldBase + '.portable');
  DeleteLegacyFileIfExists(OldDir + '\NOTICE');
  DeleteLegacyFileIfExists(OldDir + '\LICENSE');
  DeleteLegacyFileIfExists(OldDir + '\LICENSE.AGPL-3.0.txt');
  DeleteLegacyFileIfExists(OldDir + '\unins000.exe');
  DeleteLegacyFileIfExists(OldDir + '\unins000.dat');
  DeleteLegacyFileIfExists(OldDir + '\卸载 ' + LegacyProductName() + '.exe');
  DeleteLegacyFileIfExists(OldDir + '\卸载 ' + LegacyProductName() + '.dat');
  Removed := False;
  for Attempt := 1 to 3 do
  begin
    if not DirExists(OldDir) then
    begin
      Removed := True;
      break;
    end;
    if RemoveDir(OldDir) then
    begin
      Removed := True;
      break;
    end;
    Sleep(200);
  end;
  if Removed then
    Log('已移除旧安装目录: ' + OldDir)
  else if DirExists(OldDir) then
    Log('旧安装目录仍有用户文件 保留不删: ' + OldDir);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    MigrateLegacyBrandDataDir();
    if not SaveSelectedClient() then
      RaiseException('无法保存 ' + ExpectedClientDisplayName() + ' 客户端选择，安装已停止。');
    RestoreUserFiles();
    RenameUninstallerAndFixEntries();
    CleanupMalformedUninstallKey();
    SetupInstallSucceeded := True;
    PruneSetupBackups();
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  GroupShortcut: String;
begin
  // 安装时用 COM 创建的“卸载 …”快捷方式不在 Inno [Icons] 内，
  // 卸载器不会自动清理，必须在卸载流程里显式删除。
  if CurUninstallStep = usUninstall then
  begin
    GroupShortcut := ExpandConstant('{group}\') + UninstallerDisplayName() + '.lnk';
    if FileExists(GroupShortcut) then
      DeleteFile(GroupShortcut);
  end;
end;

function ShowWorkBuddyCloseDialog(): Integer;
var
  Dialog: TSetupForm;
  MessageLabel: TNewStaticText;
  DetailLabel: TNewStaticText;
  RetryButton: TNewButton;
  TerminateButton: TNewButton;
  CancelButton: TNewButton;
begin
  { 静默更新禁止模态框阻塞，直接按取消处理。 }
  if WizardSilent then
  begin
    Result := mrCancel;
    exit;
  end;
  Dialog := CreateCustomForm(ScaleX(480), ScaleY(196), False, False);
  try
    Dialog.Caption := '请先退出 ' + ExpectedClientDisplayName();
    Dialog.ClientWidth := ScaleX(480);
    Dialog.ClientHeight := ScaleY(196);
    Dialog.Position := poScreenCenter;

    MessageLabel := TNewStaticText.Create(Dialog);
    MessageLabel.Parent := Dialog;
    MessageLabel.Left := ScaleX(20);
    MessageLabel.Top := ScaleY(18);
    MessageLabel.Width := ScaleX(440);
    MessageLabel.Height := ScaleY(42);
    MessageLabel.AutoSize := False;
    MessageLabel.WordWrap := True;
    MessageLabel.Font.Style := [fsBold];
    MessageLabel.Caption := '安装前需要完全退出当前的 ' + ExpectedClientDisplayName() + '。';

    DetailLabel := TNewStaticText.Create(Dialog);
    DetailLabel.Parent := Dialog;
    DetailLabel.Left := ScaleX(20);
    DetailLabel.Top := ScaleY(64);
    DetailLabel.Width := ScaleX(440);
    DetailLabel.Height := ScaleY(50);
    DetailLabel.AutoSize := False;
    DetailLabel.WordWrap := True;
    DetailLabel.Caption := '退出后点击“重新检测”。如果客户端窗口已关闭但后台进程仍未退出，可以点击“结束进程”。只处理当前客户端，不会影响另一个客户端。';

    RetryButton := TNewButton.Create(Dialog);
    RetryButton.Parent := Dialog;
    RetryButton.Width := ScaleX(104);
    RetryButton.Height := ScaleY(28);
    RetryButton.Left := Dialog.ClientWidth - ScaleX(330);
    RetryButton.Top := ScaleY(150);
    RetryButton.Caption := '重新检测';
    RetryButton.Default := True;
    RetryButton.ModalResult := mrOk;

    TerminateButton := TNewButton.Create(Dialog);
    TerminateButton.Parent := Dialog;
    TerminateButton.Width := ScaleX(104);
    TerminateButton.Height := ScaleY(28);
    TerminateButton.Left := Dialog.ClientWidth - ScaleX(216);
    TerminateButton.Top := ScaleY(150);
    TerminateButton.Caption := '结束进程';
    TerminateButton.ModalResult := mrYes;

    CancelButton := TNewButton.Create(Dialog);
    CancelButton.Parent := Dialog;
    CancelButton.Width := ScaleX(104);
    CancelButton.Height := ScaleY(28);
    CancelButton.Left := Dialog.ClientWidth - ScaleX(106);
    CancelButton.Top := ScaleY(150);
    CancelButton.Caption := '取消';
    CancelButton.Cancel := True;
    CancelButton.ModalResult := mrCancel;

    Result := Dialog.ShowModal();
  finally
    Dialog.Free();
  end;
end;

function EnsureWorkBuddyClosed(): Boolean;
var
  ResultCode: Integer;
  Choice: Integer;
  ClientName: String;
begin
  Result := False;
  ClientName := ExpectedClientDisplayName();
  while True do
  begin
    if not RunNativeHelper('--check-workbuddy --binary "' + SelectedWorkBuddyPath + '"', ResultCode) then
    begin
      if not WizardSilent then
        MsgBox('无法启动 ' + ClientName + ' 进程检测。请检查安全软件是否拦截安装程序。', mbError, MB_OK);
      exit;
    end;
    if ResultCode = 0 then
    begin
      Result := True;
      exit;
    end;
    if ResultCode = 10 then
    begin
      { 静默安装检测到宿主未退出：不弹任何模态框，直接返回 False 由 PrepareToInstall 快速失败退出。 }
      if WizardSilent then
        exit;
      Choice := ShowWorkBuddyCloseDialog();
      if Choice = mrCancel then
        exit;
      if Choice = mrYes then
      begin
        if not RunNativeHelper('--terminate-workbuddy --binary "' + SelectedWorkBuddyPath + '" --app-dir "' + ExpandConstant('{app}') + '"', ResultCode) then
        begin
          MsgBox('无法启动 ' + ClientName + ' 结束进程操作。请检查安全软件是否拦截安装程序。', mbError, MB_OK);
          exit;
        end;
        if ResultCode <> 0 then
        begin
          if ResultCode = 11 then
            MsgBox('无法安全结束当前 ' + ClientName + ' 进程（错误码 11）。普通安装器不会跨权限强行结束进程。请点击“取消”，打开任务管理器（Ctrl+Shift+Esc），结束你刚才选择的 ' + ClientName + '；如果它是用“以管理员身份运行”启动的，请先用相同方式退出。然后直接双击安装包，再点击“重新检测”。', mbError, MB_OK)
          else if ResultCode = 12 then
            MsgBox('无法安全结束当前 ' + ClientName + ' 进程（错误码 12）。检测到多个同名进程或安装路径不一致，为避免误关其他客户端，安装已停止。请重启 Windows 后重新选择正确的 ' + ClientName + ' .exe，再次安装。', mbError, MB_OK)
          else
            MsgBox('无法安全结束当前 ' + ClientName + ' 进程（错误码 ' + IntToStr(ResultCode) + '）。请重启 Windows，确认没有 ' + ClientName + ' 窗口或后台进程后，再直接双击安装包重试。', mbError, MB_OK);
        end;
      end;
    end
    else
    begin
      if not WizardSilent then
      begin
        if ResultCode = 20 then
          MsgBox('所选路径不适用于当前安装包。请重新选择 ' + ClientName + ' 的 ' + ExpectedClientExecutableName() + ' 主程序。', mbError, MB_OK)
        else if ResultCode = 12 then
          MsgBox('无法确认 ' + ClientName + ' 是否已退出（错误码 12）。检测到多个同名进程，或进程路径与刚才选择的客户端不一致。为避免误关其他客户端，安装已停止。请重启 Windows 后重新打开安装包，并在客户端选择页面确认 .exe 路径。', mbError, MB_OK)
        else
          MsgBox('无法确认 ' + ClientName + ' 是否已退出（错误码 ' + IntToStr(ResultCode) + '）。系统没有返回可靠的进程信息，安装已停止。请重启 Windows，暂时退出安全软件的拦截功能后，再直接双击安装包重试。', mbError, MB_OK);
      end;
      exit;
    end;
  end;
end;

function ShowElevatedSessionConsent(): Boolean;
var
  Dialog: TSetupForm;
  Description: TNewStaticText;
  ContinueButton, CancelButton: TNewButton;
  ClientName: String;
  ProductName: String;
begin
  { 静默安装不弹风险确认框，未预先保存同意时按拒绝处理。 }
  if WizardSilent then
  begin
    Result := False;
    exit;
  end;
  Dialog := CreateCustomForm(ScaleX(500), ScaleY(265), False, False);
  try
    ClientName := ExpectedClientDisplayName();
    ProductName := '{#ProductName}';
    Dialog.Caption := '管理员会话兼容安装';
    Dialog.ClientWidth := ScaleX(500);
    Dialog.ClientHeight := ScaleY(265);
    Dialog.Position := poScreenCenter;
    Description := TNewStaticText.Create(Dialog);
    Description.Parent := Dialog;
    Description.Left := ScaleX(20);
    Description.Top := ScaleY(18);
    Description.Width := ScaleX(460);
    Description.Height := ScaleY(190);
    Description.AutoSize := False;
    Description.WordWrap := True;
    Description.Caption :=
      '这台电脑的 Windows 桌面本身使用管理员权限，无法通过桌面切换到普通权限。常见于内建 Administrator 账户或关闭 UAC 的电脑。' + #13#10 + #13#10 +
      '继续后，' + ProductName + ' 和由它启动的 ' + ClientName + ' 将以管理员权限运行。' + ClientName + ' 中的命令、插件和自动操作也会拥有更高权限，误操作可能影响系统文件和设置。' + #13#10 + #13#10 +
      '更稳妥的做法是使用普通权限桌面后重新安装。若仍要继续，此选择仅保存到当前用户、当前客户端和安装目录，之后双击快捷方式也会沿用。恢复普通权限桌面后会自动按普通权限启动。';
    Description.AdjustHeight();
    ContinueButton := TNewButton.Create(Dialog);
    ContinueButton.Parent := Dialog;
    ContinueButton.Caption := '我已了解风险，继续安装';
    ContinueButton.Left := ScaleX(20);
    ContinueButton.Top := Description.Top + Description.Height + ScaleY(18);
    ContinueButton.Width := ScaleX(260);
    ContinueButton.Height := ScaleY(28);
    ContinueButton.Default := False;
    ContinueButton.ModalResult := mrYes;
    CancelButton := TNewButton.Create(Dialog);
    CancelButton.Parent := Dialog;
    CancelButton.Caption := '取消安装';
    CancelButton.Left := ScaleX(360);
    CancelButton.Top := ContinueButton.Top;
    CancelButton.Width := ScaleX(120);
    CancelButton.Height := ScaleY(28);
    CancelButton.Default := True;
    CancelButton.Cancel := True;
    CancelButton.ModalResult := mrCancel;
    Dialog.ClientHeight := ContinueButton.Top + ContinueButton.Height + ScaleY(18);
    Dialog.ActiveControl := CancelButton;
    Result := Dialog.ShowModal() = mrYes;
  finally
    Dialog.Free();
  end;
end;

function ConfirmElevatedInstall(): Boolean;
var
  ResultCode: Integer;
  ProductName: String;
  ClientName: String;
begin
  ProductName := '{#ProductName}';
  ClientName := ExpectedClientDisplayName();
  if ElevatedInstallConfirmed or ElevatedSessionConfirmed then
  begin
    Result := True;
    exit;
  end;

  Result := False;
  if not RunDesktopSessionHelper('--desktop-token-status', ResultCode) then
  begin
    if not WizardSilent then
      MsgBox('无法检测 Windows 桌面权限，安装已停止。请检查安全软件是否阻止安装程序。', mbError, MB_OK);
    exit;
  end;
  if ResultCode = 5 then
  begin
    // Silent updates can reuse prior consent, but cannot create it.
    if WizardSilent then
    begin
      ElevatedSessionConfirmed := RunDesktopSessionHelper(
        '--check-elevated-session --app-dir "' + ExpandConstant('{app}') + '"', ResultCode);
      ElevatedSessionConfirmed := ElevatedSessionConfirmed and (ResultCode = 0);
    end
    else
    begin
      if not ShowElevatedSessionConsent() then
        exit;
      ElevatedSessionConfirmed := RunDesktopSessionHelper(
        '--accept-elevated-session --app-dir "' + ExpandConstant('{app}') + '"', ResultCode);
      ElevatedSessionConfirmed := ElevatedSessionConfirmed and (ResultCode = 0);
      if not ElevatedSessionConfirmed then
        MsgBox('无法保存兼容安装选择，或桌面权限已经变化。安装已停止，请重新打开安装程序。', mbError, MB_OK);
    end;
    Result := ElevatedSessionConfirmed;
    exit;
  end;
  if ResultCode <> 0 then
  begin
    if not WizardSilent then
      MsgBox('无法确认桌面适用管理员兼容模式，安装已停止。请使用普通权限桌面后重新安装。', mbError, MB_OK);
    exit;
  end;
  if WizardSilent then
    exit;
  Result := MsgBox(
    '当前安装程序是以管理员权限运行的。' + #13#10 + #13#10 +
    '仍可继续安装，但安装器不会自动启动或结束 ' + ProductName + '/' + ClientName + '。请先手动退出它们，安装完成后再双击桌面快捷方式。' + #13#10 + #13#10 +
    '是否仍然继续安装？',
    mbConfirmation,
    MB_YESNO
  ) = IDYES;
  if Result then
    ElevatedInstallConfirmed := True;
end;

function RobocopySetupTree(SourceDir, DestDir: String; var ResultCode: Integer): Boolean;
begin
  // 仅当同卷改名与 NTFS 硬链接快照都不可用（非 NTFS 卷）时才回退整目录复制。
  Result := Exec(
    ExpandConstant('{sys}\robocopy.exe'),
    '"' + SourceDir + '" "' + DestDir + '" /E /COPY:DAT /DCOPY:DAT /R:2 /W:1 /NFL /NDL /NJH /NJS /NP',
    '', SW_HIDE, ewWaitUntilTerminated, ResultCode
  );
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
  ClientName: String;
  ProductName: String;
  AppDir: String;
  BackupStamp: String;
  SnapshotOk: Boolean;
begin
  Result := '';
  ClientName := ExpectedClientDisplayName();
  ProductName := '{#ProductName}';
  if not ValidateClientSelection(False) then
  begin
    Result := '没有可用的 ' + ClientName + ' 客户端路径。请返回“' + ClientName + ' 客户端”页面选择 .exe 主程序。';
    exit;
  end;
  if IsAdmin and not ConfirmElevatedInstall then
  begin
    Result := '你已选择不继续管理员安装。可以取消安装，或返回后重新选择继续。';
    exit;
  end;
  if IsAdmin and not ElevatedSessionConfirmed then
    exit;
  if not EnsureWorkBuddyClosed() then
  begin
    if WizardSilent then
      Result := '无法确认 ' + ClientName + ' 已退出。请手动结束当前客户端后重新运行安装程序。'
    else
      Result := '无法确认 ' + ClientName + ' 已退出。可能原因是客户端仍有后台进程、进程权限高于当前用户、系统正在退出客户端，或安全软件阻止了进程检测。请手动结束当前客户端后重新运行安装程序。';
    exit;
  end;

  // 旧品牌默认安装目录（Programs\WorkDaddy 等）重定向到新品牌默认目录；
  // 静默安装或未经过目录页时也在这里兜底一次。静默 /DIR=旧目录 的原地升级不重定向。
  if ShouldRedirectLegacyDir() then
  begin
    WizardForm.DirEdit.Text := LegacyRedirectDir();
    LegacyRedirected := True;
  end;
  AppDir := ExpandConstant('{app}');

  // 旧品牌（≤ 5.2.0.25）的 daemon 与 launcher 交给旧启动器停止：只有旧启动器
  // 知道旧数据目录、旧进程名与旧启动器文件名（WorkDaddyLauncher.exe 等）。
  if LegacyInstallDetected and DirExists(LegacyInstalledDir) then
  begin
    if not StopLegacyLifecycle(ResultCode) then
    begin
      Result := '无法启动旧版本 ' + LegacyProductName() + ' 的后台进程清理。请点击“取消”，关闭安装程序后直接双击安装包重新运行；不要选择“以管理员身份运行”。';
      exit;
    end;
    if ResultCode = 13 then
    begin
      if CompareText(TrimTrailingSlash(AppDir), TrimTrailingSlash(LegacyInstalledDir)) = 0 then
        PreserveExistingLifecycle := True
      else
      begin
        Result := '检测到以管理员身份运行的旧版本 ' + LegacyProductName() + ' 仍在运行。请先完全退出旧版本（含托盘图标），再重新运行安装程序。';
        exit;
      end;
    end
    else if ResultCode = 11 then
    begin
      Result := '无法安全停止旧版本 ' + LegacyProductName() + ' 的后台进程：安装无法继续。请按提示结束旧版本 ' + LegacyProductName() + ' 与 ' + LegacyLauncherName() + ' 后重试。';
      exit;
    end
    else if ResultCode = 12 then
    begin
      Result := '安装无法继续：旧版 ' + LegacyProductName() + ' 的状态文件与实际程序不一致，或发现多个同名进程。请重启 Windows 后直接双击安装包重试。';
      exit;
    end
    else if ResultCode <> 0 then
    begin
      Result := '安装无法完成旧版本 ' + LegacyProductName() + ' 后台清理（错误码 ' + IntToStr(ResultCode) + '）。请重启 Windows，确认旧版本与 ' + ClientName + ' 都已退出后重试。';
      exit;
    end;
  end;

  // 先停客户端与 lifecycle，再创建回滚点，避免进程句柄占用导致改名失败。
  if not RunNativeHelper(
    '--stop-lifecycle --app-dir "' + AppDir + '"',
    ResultCode
  ) then
  begin
    Result := '无法启动 ' + ProductName + ' 后台进程清理。可能原因是安装器原始用户权限不可用、安全软件拦截了临时 helper，或临时目录不可写。请点击“取消”，关闭安装程序后直接双击安装包重新运行；不要选择“以管理员身份运行”。UAC 无需关闭。';
    exit;
  end;
  if ResultCode = 13 then
    // 已验证正在运行的 daemon 是本 profile 的 elevated 生命周期（通过本地
    // API 身份凭证证明），保留它并继续安装；runtime\node 跳过本次替换。
    PreserveExistingLifecycle := True
  else if ResultCode = 11 then
    Result := '无法安全停止 ' + ProductName + ' 后台进程：安装无法继续。检测到 ' + ProductName + ' 或 WorkBabbyLauncher 仍在运行，但当前安装器没有结束它的权限（错误码 11）。请按以下步骤操作：' + #13#10 +
      '1. 点击“取消”；' + #13#10 +
      '2. 按 Ctrl+Shift+Esc 打开任务管理器，结束 ' + ProductName + ' 和 WorkBabbyLauncher；' + #13#10 +
      '3. 如果 ' + ProductName + ' 是用“以管理员身份运行”启动的，请先用相同权限退出；' + #13#10 +
      '4. 确认 UAC 已开启并重启 Windows，然后直接双击安装包重试。不要选择“以管理员身份运行”。'
  else if ResultCode = 12 then
    Result := '安装无法继续：旧版 ' + ProductName + ' 的状态文件与实际程序不一致，或发现多个同名进程（错误码 12）。为避免误关其他程序，安装器没有强行处理。请重启 Windows，确认 ' + ClientName + ' 已完全退出，并直接双击安装包重试；不要手动删除 ' + ProductName + ' 数据目录。'
  else if ResultCode <> 0 then
    Result := '安装无法完成 ' + ProductName + ' 后台清理（错误码 ' + IntToStr(ResultCode) + '）。系统没有返回可靠的进程信息，可能是安全软件拦截或文件仍被占用。请重启 Windows，确认 ' + ClientName + ' 和 ' + ProductName + ' 都已退出后，直接双击安装包重试。';
  if Result <> '' then
    exit;

  if DirExists(AppDir) then
  begin
    SetupUserFiles := TStringList.Create();
    CollectAppFiles(AppDir, '', '', SetupUserFiles);
    BackupStamp := GetDateTimeString('yyyymmddhhnnss', #0, #0);
    SetupBackupStamp := BackupStamp;
    SetupBackupDir := AppDir + '.setup-backup-' + BackupStamp;
    while DirExists(SetupBackupDir) or FileExists(SetupBackupDir) do
      SetupBackupDir := SetupBackupDir + '-new';
    // 同卷改名作回滚点：秒级完成且 0 字节额外占用，Setup 会装进全新 {app}。
    if RenameFile(AppDir, SetupBackupDir) then
    begin
      SetupBackupMode := 'rename';
      SetupBackupMade := True;
      Log('Setup 同卷改名回滚点: ' + SetupBackupDir);
    end
    else
    begin
      Log('Setup 改名失败 尝试 NTFS 硬链接快照: ' + SetupBackupDir);
      SnapshotOk := CreateHardlinkTree(AppDir, SetupBackupDir);
      if SnapshotOk then
        SetupBackupMode := 'hardlink'
      else
      begin
        DelTree(SetupBackupDir, True, True, True);
        Log('Setup NTFS 硬链接快照不可用 仅非 NTFS 回退 robocopy');
        SnapshotOk := RobocopySetupTree(AppDir, SetupBackupDir, ResultCode) and (ResultCode < 8);
        if SnapshotOk then
          SetupBackupMode := 'copy';
      end;
      if not SnapshotOk then
      begin
        SetupBackupDir := '';
        SetupBackupStamp := '';
        SetupBackupMade := False;
        Result := '无法创建当前安装目录的回滚点 安装已停止且原文件未被改写 请检查磁盘空间 目录权限和安全软件后重试';
        exit;
      end;
      SetupBackupMade := True;
      Log('Setup 安装前回滚点: ' + SetupBackupDir + ' mode=' + SetupBackupMode);
    end;
  end;
end;

procedure DeinitializeSetup();
var
  ResultCode: Integer;
  AppDir: String;
  Attempt: Integer;
  Deleted, Restored: Boolean;
begin
  try
    // 旧品牌覆盖升级成功：清理旧快捷方式与旧默认安装目录里的旧版托管文件
    // （默认安装目录已重定向到新品牌目录；用户自有文件保留并写日志）。
    if SetupInstallSucceeded and LegacyInstallDetected then
    begin
      CleanupLegacyShortcuts();
      CleanupLegacyInstallDir();
      // 旧品牌目录名的回滚点（WorkDaddy AI.setup-backup-* / CodeDaddy CN.setup-backup-*）
      // 在新版启动后的 setup-backup-cleanup 只按新目录名匹配，永远扫不到这份旧名回滚点。
      // 重定向安装和静默原地升级都会留下它；安装成功且用户文件全部回拷后在这里回收，
      // 回拷有警告则保留供手工找回。
      if (LegacyRedirected or (CompareText(TrimTrailingSlash(LegacyInstalledDir), TrimTrailingSlash(ExpandConstant('{app}'))) = 0)) and
         SetupBackupMade and (SetupBackupDir <> '') and
         (not SetupRestoreWarning) and DirExists(SetupBackupDir) then
      begin
        if DelTree(SetupBackupDir, True, True, True) then
          Log('已清理旧品牌回滚点: ' + SetupBackupDir)
        else
          Log('旧品牌回滚点清理失败 已保留: ' + SetupBackupDir);
      end;
    end;
    // Inno 在文件复制/安装器中断时不一定自动回滚：删掉半成品 {app} 并把回滚点
    // 改回原名，秒级恢复且不堆 .setup-failed-*；改名回退失败必须明确报错。
    if SetupBackupMade and not SetupInstallSucceeded then
    begin
      Log('Setup 安装未完成 开始从回滚点恢复: ' + SetupBackupDir + ' mode=' + SetupBackupMode);
      RunNativeHelper('--stop-lifecycle --app-dir "' + ExpandConstant('{app}') + '"', ResultCode);
      AppDir := ExpandConstant('{app}');
      Deleted := True;
      if DirExists(AppDir) then
      begin
        Deleted := False;
        for Attempt := 1 to 3 do
        begin
          if DelTree(AppDir, True, True, True) then
          begin
            Deleted := True;
            break;
          end;
          Sleep(300);
        end;
      end;
      if not Deleted then
      begin
        Log('Setup 无法删除半成品安装目录 回滚点保留在: ' + SetupBackupDir);
        if not WizardSilent then
          MsgBox('安装失败且无法清理未完成目录 原版本回滚点已保留 请不要删除该目录 ' + SetupBackupDir, mbError, MB_OK);
        exit;
      end;
      Restored := RenameFile(SetupBackupDir, AppDir);
      if Restored then
      begin
        Log('Setup 已把回滚点改回原安装目录: ' + AppDir);
        SetupBackupDir := '';
      end
      else
      begin
        Log('Setup 改名回退失败 回滚点保留在: ' + SetupBackupDir);
        if not WizardSilent then
          MsgBox('安装失败且自动恢复未完成 原版本回滚点已保留 请手动把该目录改回原名 ' + SetupBackupDir, mbError, MB_OK);
      end;
    end;
  finally
    if SetupUserFiles <> nil then
    begin
      SetupUserFiles.Free();
      SetupUserFiles := nil;
    end;
  end;
end;
