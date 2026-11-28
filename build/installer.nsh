; Adds a "Choose Data Folder" page after the install-directory page and records
; the choice in %APPDATA%\PicVirac\datadir.txt, which the app reads on startup.
!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"

!ifndef BUILD_UNINSTALLER
  Var PvDataDir
  Var PvDataDirText

  !macro customPageAfterChangeDir
    Page custom PvDataDirPageCreate PvDataDirPageLeave
  !macroend

  Function PvDataDirPageCreate
    ${If} $PvDataDir == ""
      StrCpy $PvDataDir "$DOCUMENTS\PicVirac"
    ${EndIf}
    !insertmacro MUI_HEADER_TEXT "Choose Data Folder" "Where should PicVirac keep its AI models, cache and settings?"
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}
    ${NSD_CreateLabel} 0 0 100% 36u "PicVirac downloads on-device AI models (about 90 MB) and stores its scan cache and settings in this folder. You can change it later in Settings."
    Pop $0
    ${NSD_CreateDirRequest} 0 44u 75% 13u "$PvDataDir"
    Pop $PvDataDirText
    ${NSD_CreateBrowseButton} 77% 43u 23% 15u "Browse..."
    Pop $0
    ${NSD_OnClick} $0 PvDataDirBrowse
    nsDialogs::Show
  FunctionEnd

  Function PvDataDirBrowse
    ${NSD_GetText} $PvDataDirText $0
    nsDialogs::SelectFolderDialog "Select PicVirac data folder" "$0"
    Pop $0
    ${If} $0 != error
      ${NSD_SetText} $PvDataDirText "$0"
    ${EndIf}
  FunctionEnd

  Function PvDataDirPageLeave
    ${NSD_GetText} $PvDataDirText $PvDataDir
    ${If} $PvDataDir == ""
      MessageBox MB_OK|MB_ICONEXCLAMATION "Please choose a data folder."
      Abort
    ${EndIf}
    ClearErrors
    CreateDirectory "$PvDataDir"
    ${If} ${Errors}
      MessageBox MB_OK|MB_ICONEXCLAMATION "Cannot create the folder $PvDataDir. Please choose another location."
      Abort
    ${EndIf}
  FunctionEnd

  !macro customInstall
    ${If} $PvDataDir != ""
      SetShellVarContext current
      CreateDirectory "$APPDATA\PicVirac"
      FileOpen $0 "$APPDATA\PicVirac\datadir.txt" w
      FileWriteWord $0 0xFEFF
      FileWriteUTF16LE $0 "$PvDataDir"
      FileClose $0
      ${If} $installMode == "all"
        SetShellVarContext all
      ${EndIf}
    ${EndIf}
  !macroend
!endif
