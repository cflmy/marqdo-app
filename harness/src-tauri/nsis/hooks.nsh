; MQDH Windows NSIS hooks: bind Start Menu, Desktop, and Taskbar shortcuts to a
; content-hashed icon file (`mqdh-icon-<sha8>.ico`) and flush Windows Shell
; notifications so fresh installs and overwrite upgrades immediately pick up
; the current Marqdo icon without stale Explorer iconcache_*.db hits.
!define MQDH_ICON_FILENAME "mqdh-icon-c955b92a.ico"

!macro MQDH_REFRESH_SHORTCUT link_path
  Delete "${link_path}"
  CreateShortCut "${link_path}" "$INSTDIR\${MAINBINARYNAME}.exe" "" "$INSTDIR\${MQDH_ICON_FILENAME}" 0
  ; SHCNE_UPDATEITEM (0x00002000), SHCNF_PATHW | SHCNF_FLUSH (0x1005)
  System::Call 'shell32.dll::SHChangeNotify(i 0x00002000, i 0x1005, w "${link_path}", p 0)'
!macroend

!macro NSIS_HOOK_PREINSTALL
  Delete "$INSTDIR\mqdh-icon-*.ico"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  SetOutPath "$INSTDIR"
  Delete "$INSTDIR\mqdh-icon-*.ico"
  File "/oname=$INSTDIR\${MQDH_ICON_FILENAME}" "${__FILEDIR__}\..\icons\icon.ico"

  ; Always bind the Start Menu shortcut to the hashed icon resource index 0.
  !insertmacro MQDH_REFRESH_SHORTCUT "$SMPROGRAMS\${PRODUCTNAME}.lnk"

  ; Refresh nested Start Menu shortcut if created by an older or custom layout.
  IfFileExists "$SMPROGRAMS\${PRODUCTNAME}\${PRODUCTNAME}.lnk" 0 mqdh_skip_nested_sm
    !insertmacro MQDH_REFRESH_SHORTCUT "$SMPROGRAMS\${PRODUCTNAME}\${PRODUCTNAME}.lnk"
  mqdh_skip_nested_sm:

  ; Refresh Desktop shortcut whenever created on fresh install or kept across upgrades.
  IfFileExists "$DESKTOP\${PRODUCTNAME}.lnk" 0 mqdh_skip_desktop
    !insertmacro MQDH_REFRESH_SHORTCUT "$DESKTOP\${PRODUCTNAME}.lnk"
  mqdh_skip_desktop:

  ; Refresh Taskbar pinned shortcut if the user pinned an older MQDH version.
  IfFileExists "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\${PRODUCTNAME}.lnk" 0 mqdh_skip_taskbar
    !insertmacro MQDH_REFRESH_SHORTCUT "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\${PRODUCTNAME}.lnk"
  mqdh_skip_taskbar:

  ; Notify Explorer synchronously about the updated executable, icon, and shell folders.
  System::Call 'shell32.dll::SHChangeNotify(i 0x00002000, i 0x1005, w "$INSTDIR\${MAINBINARYNAME}.exe", p 0)'
  System::Call 'shell32.dll::SHChangeNotify(i 0x00002000, i 0x1005, w "$INSTDIR\${MQDH_ICON_FILENAME}", p 0)'
  ; SHCNE_UPDATEDIR (0x00001000), SHCNF_PATHW | SHCNF_FLUSH (0x1005)
  System::Call 'shell32.dll::SHChangeNotify(i 0x00001000, i 0x1005, w "$DESKTOP", p 0)'
  System::Call 'shell32.dll::SHChangeNotify(i 0x00001000, i 0x1005, w "$SMPROGRAMS", p 0)'
  ; SHCNE_ASSOCCHANGED (0x08000000), SHCNF_IDLIST | SHCNF_FLUSH (0x1000)
  System::Call 'shell32.dll::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$INSTDIR\mqdh-icon-*.ico"
  System::Call 'shell32.dll::SHChangeNotify(i 0x00001000, i 0x1005, w "$DESKTOP", p 0)'
  System::Call 'shell32.dll::SHChangeNotify(i 0x00001000, i 0x1005, w "$SMPROGRAMS", p 0)'
  System::Call 'shell32.dll::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)'
!macroend
