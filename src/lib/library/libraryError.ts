import type { AppLocale } from '../settings/settingsStore.ts'

// Commands expose literal errors. Translate exact application messages only.
// File names, OS diagnostics and unknown errors remain intact.
const messages = new Map<string, string>([
  ['媒体编号超出安全范围，已停止加载以免选错文件。', 'Unsafe media ID. Loading stopped to avoid selecting the wrong file.'],
  ['媒体库扫描或维护任务正在进行中，请稍后重试', 'Library maintenance is in progress. Try again shortly.'],
  ['目录离线或卷已更换。请通过添加目录重新选择原目录，索引已保留。', 'Folder offline or drive changed. Add the original folder again. Your index has been kept.'],
  ['媒体根目录不存在', 'The media folder no longer exists.'],
  ['文件当前离线或所在卷已断开', 'The file is offline or its drive is disconnected.'],
  ['媒体根目录卷标已变更，请先重新扫描', 'The source drive changed. Rescan the folder first.'],
  ['磁盘文件已被修改或替换，请重新扫描后再试', 'File changed or replaced. Rescan and try again.'],
  ['CUE 分轨共享整轨母带文件，不能直接移入回收站', 'CUE tracks share a source file and cannot be recycled separately.'],
  ['目标文件内容已变化，请重新扫描', 'File contents changed. Rescan the folder.'],
  ['安全拦截：没有其他可验证的完整副本，已拒绝删除', 'No other complete copy could be verified. The file was kept.'],
  ['目标文件已被替换，请重新扫描', 'File replaced. Rescan the folder.'],
  ['请选择可读取的本地目录', 'Select a readable local folder.'],
  ['请拖入本地文件夹以导入媒体目录', 'Drop a local folder to add its media.'],
  ['无效的媒体编号', 'Invalid media ID.'],
  ['当前平台暂不支持移入回收站', 'Moving files to the Recycle Bin is unavailable on this platform.'],
  ['扫描期间卷发生变化，已保留旧索引', 'Drive changed during the scan. Your previous index was kept.'],
  ['请选择实际目录，不能选择目录链接', 'Choose the original folder instead of a link.'],
  ['CUE 文件正在写入，请稍后重试', 'The CUE file is being written. Try again shortly.'],
  ['路径无法无损转换为 UTF-8', 'The path cannot be represented in UTF-8.'],
  ['无效的媒体或档案盒编号', 'Invalid media or case ID.'],
  ['请输入标题并选择媒体', 'Enter a title and choose media.'],
  ['未知档案盒样式', 'Unknown case style.'],
  ['档案盒内媒体不能重复', 'Each item can appear only once in a case.'],
  ['档案盒不存在或为只读精选集', 'This case is missing or read-only.'],
  ['所选媒体已不在库中', 'The selected media is no longer in the library.'],
  ['系统精选集不可删除', 'The built-in picks collection cannot be deleted.'],
  ['档案盒不存在或已删除', 'This case is missing or was deleted.'],
  ['卷已更换', 'The drive has changed.'],
  ['文件已替换，请重新扫描', 'File replaced. Rescan the folder.'],
  ['无效媒体路径', 'Invalid media path.'],
  ['媒体不可用', 'Media unavailable.'],
  ['目录不存在', 'Folder not found.'],
  ['未知分类', 'Unknown category.']
])

export function libraryError(raw: string, locale: AppLocale): string {
  const message = raw.replace(/^Error: /, '')
  if (locale === 'zh') return message
  const code = /^移入回收站失败 \(code=(-?\d+)\)$/.exec(message)?.[1]
  if (code) return 'Could not move the file to the Recycle Bin (code ' + code + ').'
  return messages.get(message) ?? message
}
