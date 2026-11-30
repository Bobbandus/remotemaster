; RemoteMaster gömmer sig vid klockan när någon försöker stänga fönstret, så installern
; kan inte stänga den på vanligt sätt. Avsluta den hårt i stället, annars fastnar
; en manuell installation på "RemoteMaster körs, stäng den".
!macro customCheckAppRunning
  nsExec::Exec `"$SYSDIR\taskkill.exe" /f /t /im "${APP_EXECUTABLE_FILENAME}"`
  Pop $0
  Sleep 1500
!macroend
