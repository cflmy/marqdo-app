; MQDH Windows NSIS hooks: refresh the Explorer shell icon cache after
; install/upgrade and uninstall so Desktop, Start Menu, and Taskbar shortcuts
; immediately pick up the updated Marqdo application icon.
!macro NSIS_HOOK_POSTINSTALL
  ; SHCNE_ASSOCCHANGED (0x08000000), SHCNF_IDLIST (0)
  System::Call 'shell32.dll::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  System::Call 'shell32.dll::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
