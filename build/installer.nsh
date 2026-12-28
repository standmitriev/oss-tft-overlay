; Remove the "Start with Windows" login item on uninstall, but keep it when the
; uninstaller runs as part of an update so autostart survives upgrades.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "TFT Overlay"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "TFT Overlay"
  ${endIf}
!macroend
