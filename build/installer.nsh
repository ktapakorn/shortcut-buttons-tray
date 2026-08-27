!macro customInstall
  FileOpen $0 "$INSTDIR\config-reset.stamp" w
  FileWrite $0 "${__DATE__} ${__TIME__} $HWNDPARENT"
  FileClose $0
!macroend
