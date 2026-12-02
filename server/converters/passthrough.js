import fs from 'fs';
import path from 'path';
import { registerConverter } from './registry.js';

/**
 * 原样复制转换器 —— 仅作为自定义转换器的实现模板。
 * 真正的游戏转换器应在这里读取源文件、做字节转换，再写入 outputDir；
 * 不要在 convert() 里直接写目标存档目录（由调用方负责备份与落盘）。
 */
export default registerConverter({
  id: 'passthrough',
  name: '原样复制（模板）',
  description: '把输入文件原样复制到输出目录；用于演示转换器接口，不做任何字节变换。',
  convert(inputFiles, outputDir) {
    fs.mkdirSync(outputDir, { recursive: true });
    const written = [];
    for (const f of inputFiles) {
      if (!f?.filePath || !fs.existsSync(f.filePath)) continue;
      const dest = path.join(outputDir, f.fileName || path.basename(f.filePath));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = `${dest}.convert-tmp.${process.pid}`;
      fs.copyFileSync(f.filePath, tmp);
      fs.renameSync(tmp, dest);
      written.push({ fileName: f.fileName || path.basename(f.filePath), path: dest, size: fs.statSync(dest).size });
    }
    return { written: written.length, files: written };
  },
});