/** 复制文本：优先 Clipboard API，被拒（没权限 / 页面没聚焦）时退回 execCommand；都失败抛错，调用方别误报成功 */
export async function writeClipboard(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      // 退回 execCommand
    }
  }
  const ta = document.createElement('textarea')
  ta.value = text
  ta.setAttribute('readonly', '')
  ta.style.position = 'absolute'
  ta.style.left = '-9999px'
  document.body.appendChild(ta)
  let ok = false
  try {
    ta.select()
    ok = document.execCommand('copy')
  } finally {
    document.body.removeChild(ta)
  }
  if (!ok) throw new Error('复制失败')
}
