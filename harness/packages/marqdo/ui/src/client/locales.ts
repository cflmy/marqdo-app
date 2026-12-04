/** Product navigation and read-only plugin inventory in English. */
export const en = {
  product: 'Marqdo Harness',
  marqdo: 'Marqdo',
  plugins: 'Plugins',
  loading: 'Loading plugins…',
  failed: 'Plugins could not be loaded.',
  retry: 'Retry',
  empty: 'No plugins are configured.',
  enabled: 'Enabled',
  disabled: 'Disabled',
  failedPlugin: 'Failed to start',
}

/** Product navigation and read-only plugin inventory in Simplified Chinese. */
export const zh: Record<keyof typeof en, string> = {
  product: 'Marqdo Harness',
  marqdo: 'Marqdo',
  plugins: '插件',
  loading: '正在读取插件…',
  failed: '无法读取插件',
  retry: '重试',
  empty: '当前没有配置插件',
  enabled: '已启用',
  disabled: '已停用',
  failedPlugin: '启动失败',
}
