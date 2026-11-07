; Скрипт сборщика установщика Inno Setup для «DownloadIt»
; Автономный установщик "все в одном" со всеми библиотеками (VC++ Runtime, WebView2, FFmpeg, yt-dlp, QuickJS)

#define MyAppName "DownloadIt"
#define MyAppVersion "1.0.0"
#define MyAppPublisher "NewTech LLC"
#define MyAppExeName "DownloadIt.exe"

[Setup]
AppId={{8B5C9A20-4E8F-4B9F-8342-9908F09452F1}}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={localappdata}\DownloadIt
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=installer_output
OutputBaseFilename=DownloadIt_Install
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\icon.ico
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
DisableWelcomePage=no
CloseApplications=yes
RestartApplications=no
VersionInfoVersion=1.0.0.0
VersionInfoCompany=NewTech LLC
VersionInfoDescription=DownloadIt Video Downloader
VersionInfoTextVersion=1.0.0
VersionInfoCopyright=Copyright (C) 2026 NewTech LLC
VersionInfoProductName=DownloadIt
VersionInfoProductVersion=1.0.0

[Languages]
Name: "russian"; MessagesFile: "compiler:Languages\Russian.isl"

[Tasks]
Name: "desktopicon"; Description: "Создать ярлык на Рабочем столе"; GroupDescription: "Ярлыки:"; Flags: checkedonce
Name: "autostart"; Description: "Автоматически запускать программу при включении компьютера (в трее возле часов)"; GroupDescription: "Автозапуск:"

[Files]
; Главный исполняемый файл и иконка
Source: "DownloadIt.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "icon.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "app_info.json"; DestDir: "{app}"; Flags: ignoreversion

; Системные библиотеки Visual C++ Runtime (работает на чистых Windows 10/11)
Source: "redist\*.dll"; DestDir: "{app}"; Flags: ignoreversion

; Автоустановщик WebView2 (распаковывается во временную папку и запускается только если WebView2 отсутствует)
Source: "bin\MicrosoftEdgeWebview2Setup.exe"; DestDir: "{tmp}"; Flags: deleteafterinstall

; Необходимые утилиты (ffmpeg, yt-dlp, quickjs)
Source: "bin\ffmpeg.exe"; DestDir: "{app}\bin"; Flags: ignoreversion
Source: "bin\yt-dlp.exe"; DestDir: "{app}\bin"; Flags: ignoreversion
Source: "bin\qjs.exe"; DestDir: "{app}\bin"; Flags: ignoreversion
Source: "bin\cookies.txt"; DestDir: "{app}\bin"; Flags: ignoreversion onlyifdoesntexist

; Папка интерфейса пользователя (HTML/CSS/JS)
Source: "ui\*"; DestDir: "{app}\ui"; Flags: ignoreversion recursesubdirs createallsubdirs

; Папка расширения для браузера
Source: "browser-extension\*"; DestDir: "{app}\browser-extension"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
; Ярлык в меню Пуск
Name: "{autoprograms}\{#MyAppName}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\icon.ico"
Name: "{autoprograms}\{#MyAppName}\Папка с расширением для браузера"; Filename: "{app}\browser-extension"
Name: "{autoprograms}\{#MyAppName}\Инструкция по браузеру"; Filename: "{app}\browser-extension\КАК_УСТАНОВИТЬ.txt"
Name: "{autoprograms}\{#MyAppName}\Удалить программу"; Filename: "{uninstallexe}"

; Ярлык на Рабочем столе
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\icon.ico"; Tasks: desktopicon

[Registry]
; Автозапуск при входе пользователя в систему
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "DownloadIt"; ValueData: """{app}\{#MyAppExeName}"" --minimized"; Flags: uninsdeletevalue; Tasks: autostart

[Run]
; Запуск программы после установки
Filename: "{app}\{#MyAppExeName}"; Description: "Запустить {#MyAppName} сейчас"; Flags: nowait postinstall skipifsilent
; Открытие инструкции по расширению (по желанию)
Filename: "{app}\browser-extension\КАК_УСТАНОВИТЬ.txt"; Description: "Открыть инструкцию по добавлению кнопки в браузер"; Flags: postinstall shellexec skipifsilent unchecked

[Code]
// Проверка наличия WebView2 Runtime на компьютере
function IsWebView2Installed(): Boolean;
var
  VersionStr: String;
begin
  Result := RegQueryStringValue(HKLM, 'SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', VersionStr) or
            RegQueryStringValue(HKLM, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', VersionStr) or
            RegQueryStringValue(HKCU, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', VersionStr);
end;

// Если WebView2 отсутствует (например, на старой Windows 10), доустанавливаем его тихо
procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
begin
  if CurStep = ssPostInstall then
  begin
    if not IsWebView2Installed() then
    begin
      WizardForm.StatusLabel.Caption := 'Установка системного компонента Microsoft WebView2...';
      Exec(ExpandConstant('{tmp}\MicrosoftEdgeWebview2Setup.exe'), '/silent /install', '', SW_SHOW, ewWaitUntilTerminated, ResultCode);
    end;
  end;
end;

// Перед установкой закрываем ранее запущенные процессы
function InitializeSetup(): Boolean;
var
  ErrorCode: Integer;
begin
  Exec('taskkill.exe', '/F /IM DownloadIt.exe /T', '', SW_HIDE, ewWaitUntilTerminated, ErrorCode);
  Exec('taskkill.exe', '/F /IM Скачивальщик.exe /T', '', SW_HIDE, ewWaitUntilTerminated, ErrorCode);
  Result := True;
end;

// Перед удалением также закрываем приложение
function InitializeUninstall(): Boolean;
var
  ErrorCode: Integer;
begin
  Exec('taskkill.exe', '/F /IM DownloadIt.exe /T', '', SW_HIDE, ewWaitUntilTerminated, ErrorCode);
  Exec('taskkill.exe', '/F /IM Скачивальщик.exe /T', '', SW_HIDE, ewWaitUntilTerminated, ErrorCode);
  Result := True;
end;
