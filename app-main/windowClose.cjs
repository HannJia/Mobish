// 点窗口 X 的退出确认在页面里弹出（src/services/windowClose.ts 的 decideWindowClose）。
// 这里只剩最后一道保护：书架等无需确认的页面关窗时，若页面仍拦下卸载，用系统框问一次。
function dirtyUnloadDialogOptions() {
  return {
    type: 'warning',
    title: '退出墨笔生花？',
    message: '当前页面还有未保存的修改。',
    detail: '继续退出会丢弃这些修改。已保存的灵感对话和输入框草稿可从历史会话恢复。',
    buttons: ['继续编辑', '退出'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  }
}

function approveWindowUnload(event, window, dialog, approval, reset) {
  if (approval === 'discard' || approval === 'confirmed' || approval === 'update') {
    event.preventDefault()
  } else if (approval === 'saved') {
    // 关窗时窗口已先隐藏；重新显示，确认框才看得见。
    if (window.isVisible && !window.isVisible()) window.show()
    if (dialog.showMessageBoxSync(window, dirtyUnloadDialogOptions()) === 1) event.preventDefault()
    else reset()
  }
}

module.exports = { approveWindowUnload }
