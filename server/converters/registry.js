/**
 * 游戏专用转换器注册表。
 *
 * 背景：部分游戏（如幻兽帕鲁）两端字节布局不同，通用「就地替换」会失败。
 * 本框架给这类游戏一个显式入口：注册一个 converter，把输入文件转换成目标端
 * 可读的字节，再交给现有备份/校验/回滚链路。默认不注册任何游戏专用转换器——
 * 帕鲁等仍需外部工具，避免误开危险路径。
 */

const registry = new Map();

export function registerConverter(converter) {
  if (!converter || !converter.id || typeof converter.convert !== 'function') {
    throw new Error('转换器必须包含 id 与 convert(inputFiles, outputDir, options)');
  }
  registry.set(converter.id, converter);
  return converter;
}

export function getConverter(id) {
  return registry.get(id) || null;
}

export function listConverters() {
  return [...registry.values()].map(({ id, name, description }) => ({ id, name, description: description || '' }));
}