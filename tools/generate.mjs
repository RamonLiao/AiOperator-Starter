// 用法：node tools/generate.mjs [--check] [--root <工作區>]
// 依 tools/features/*.mjs 重新產生 platform_demo 的共用檔；--check 只比對，有差異就 exit 1。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { META, loadFeatures, renderShared } from './lib.mjs';
import { renderRemovalDoc, renderReadmeBlock, applyReadmeBlock, applyBlock, renderChangelogBlock } from './removal-table.mjs';

export { META };

async function main(argv) {
  const check = argv.includes('--check');
  const i = argv.indexOf('--root');
  const root = path.resolve(i >= 0 ? argv[i + 1] : path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
  const features = await loadFeatures(root);
  const shared = renderShared(features, META);
  const readmeFile = path.join(root, 'README.md');
  if (!fs.existsSync(readmeFile)) throw new Error('找不到 ' + readmeFile + '（--root 要指到含 README.md 的工作區）');
  const outputs = {};
  for (const [rel, text] of Object.entries(shared)) outputs[path.join(META.code, rel)] = text;
  outputs['能力對照與移除.md'] = renderRemovalDoc(features);
  // README 只換標記之間那一段；標記以外的原文不動
  outputs['README.md'] = applyReadmeBlock(fs.readFileSync(readmeFile, 'utf8'), renderReadmeBlock(features, META));
  // CHANGELOG 的能力清單同樣只換標記之間那一段
  const changelogFile = path.join(root, META.code, 'CHANGELOG.md');
  if (!fs.existsSync(changelogFile)) throw new Error('找不到 ' + changelogFile);
  outputs[path.join(META.code, 'CHANGELOG.md')] = applyBlock(fs.readFileSync(changelogFile, 'utf8'), renderChangelogBlock(features), META.code + '/CHANGELOG.md');
  const diff = [];
  for (const [rel, text] of Object.entries(outputs)) {
    const file = path.join(root, rel);
    const now = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (now === text) continue;
    diff.push(rel);
    if (!check) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
  }
  if (check) {
    if (diff.length) {
      console.error('共用檔與描述檔不一致（請執行 npm run demo:generate）：\n  ' + diff.join('\n  '));
      return 1;
    }
    console.log('共用檔與描述檔一致（' + Object.keys(outputs).length + ' 個檔案）');
    return 0;
  }
  console.log(diff.length ? '已更新：\n  ' + diff.join('\n  ') : '共用檔已是最新');
  return 0;
}

// 兩邊都取 realpath：從 symlink 路徑（例如 macOS 的 /var → /private/var）執行時不能靜默什麼都不做
if (process.argv[1] && fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1])) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error('錯誤：' + e.message); process.exit(1); });
}
