; 录播宝的 NSIS 安装钩子（tauri.conf.json 的 bundle.windows.nsis.installerHooks）。

; 应用内更新时，tauri-plugin-updater 先启动安装器，再结束旧进程。旧进程还没退完时，
; 模板里的 CheckIfAppIsRunning 用 Restart Manager 检查，会因为无权关闭正在退出的进程
; 报「权限不足，无法关闭 录播宝」并中止安装。所以更新模式下先最多等 10 秒，等旧进程退出；
; 超时后照常交给 CheckIfAppIsRunning 处理。普通安装不等。
!macro NSIS_HOOK_PREINSTALL
  ${If} $UpdateMode = 1
    Push $0
    Push $1
    Push $2
    Push $3
    Push $R7
    Push $R8
    Push $R9
    StrCpy $R8 0
    lubobao_wait_old_app:
      StrCpy $R9 0
      !insertmacro RestartManager_StartSession $R7
      ${If} $R7 != ""
        !insertmacro RestartManager_RegisterFile $R7 "$INSTDIR\${MAINBINARYNAME}.exe"
        ${If} $0 = 0
          System::Call 'RSTRTMGR::RmGetList(p R7, *i .r1, *i .r2, p 0, *i .r3) i .r0'
          ; ERROR_MORE_DATA 表示还有进程在用这个文件
          ${If} $0 = ${ERROR_MORE_DATA}
            StrCpy $R9 1
          ${EndIf}
        ${EndIf}
        !insertmacro RestartManager_EndSession $R7
      ${EndIf}
      ${If} $R9 = 1
      ${AndIf} $R8 < 20
        Sleep 500
        IntOp $R8 $R8 + 1
        Goto lubobao_wait_old_app
      ${EndIf}
    Pop $R9
    Pop $R8
    Pop $R7
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  ${EndIf}
!macroend
