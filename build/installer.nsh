; 安装程序界面显示中文名。只改显示用的 PRODUCT_NAME；
; 程序文件名和安装目录仍用 mobish（由 PRODUCT_FILENAME 决定），卸载项注册表键由 APP_GUID 决定，也不变。
; “应用和功能”里的显示名由 package.json 的 nsis.uninstallDisplayName 设置。
; electron-builder 把本文件放在模板和提示语之前，所以窗口标题、底部版本栏和提示语都会使用这里的名字。
!undef PRODUCT_NAME
!define PRODUCT_NAME "墨笔生花"

; 用“浏览”选择位置后，自动在所选文件夹后面补上 mobish（NSIS 会把 InstallDir 的最后一级追加到所选路径）。
; 实际默认安装位置仍由 electron-builder 在 .onInit 中设置；手动输入不含 mobish 的路径时，模板在开始安装前也会补上。
InstallDir "$LOCALAPPDATA\Programs\mobish"

; 模板只在图形界面的安装页（instFilesPre）补 mobish，静默安装（/S /D=D:\Install）不经过这一页，会直接装进所选文件夹。
; 卸载会删除整个安装目录，装进 D:\Install 这类共用文件夹后再卸载会连带删掉其他软件。
; 所以只在命令行用 /D= 指定了位置时补上：最后一级文件夹不叫 mobish（不分大小写）就在末尾加 \mobish。
; 不用模板“路径里含 mobish”的判断：E:\Mobish-备份\软件 这类路径也含 mobish，会被当成专用文件夹。
; 没有 /D= 时（图形界面默认位置、软件内更新沿用注册表里的原位置）保持原样，已有安装不会被挪动。
!macro customInit
  Push $0
  Push $1
  !insertmacro GetDParameter $0
  ${If} $0 != ""
    StrCpy $1 $INSTDIR 1 -1
    ${If} $1 == "\"
      StrCpy $INSTDIR $INSTDIR -1
    ${EndIf}
    StrLen $1 "\${APP_FILENAME}"
    IntOp $1 0 - $1
    StrCpy $1 $INSTDIR "" $1
    ; LogicLib 的 == 用 StrCmp，不分大小写。
    ${If} $1 != "\${APP_FILENAME}"
      StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
    ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
!macroend
!define MUI_DIRECTORYPAGE_TEXT_TOP "墨笔生花会安装到所选位置下的 mobish 文件夹中，例如选择 D:\ 会安装到 D:\mobish。$\r$\n$\r$\n要安装到其他位置，单击 [浏览(B)...]；单击 [安装(I)] 开始安装。"
