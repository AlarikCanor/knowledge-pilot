/**
 * cli/ingest.ts —— 批量导入本地文件 / 目录到知识库
 *
 * 用法：
 *   npm run ingest -- ./sample-docs
 *   npm run ingest -- ./a.pdf ./b.md
 */

import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { createContainer } from '../container.js';
import { isSupportedFile } from '../ingest/parsers.js';

/** 递归收集目录下的受支持文件 */
function collectFiles(target: string, out: string[]): void {
  const stat = fs.statSync(target);
  if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(target)) {
      if (entry.startsWith('.') || entry === 'node_modules') continue;
      collectFiles(path.join(target, entry), out);
    }
  } else if (stat.isFile() && isSupportedFile(target)) {
    out.push(target);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.log('用法：npm run ingest -- <文件或目录> [...]');
    process.exit(1);
  }

  const files: string[] = [];
  for (const a of args) {
    const abs = path.resolve(process.cwd(), a);
    if (!fs.existsSync(abs)) {
      console.error(`路径不存在：${abs}`);
      process.exit(1);
    }
    collectFiles(abs, files);
  }

  if (files.length === 0) {
    console.log('没有找到受支持的文件（支持：.pdf .docx .txt .md .csv .json .html 等）');
    process.exit(0);
  }

  const container = createContainer(loadConfig());
  let ok = 0;
  let dup = 0;
  let failed = 0;

  for (const f of files) {
    try {
      const r = await container.documentService.ingestFilePath(f);
      if (r.duplicate) {
        dup++;
        console.log(`= 跳过（内容重复）：${path.basename(f)}`);
      } else {
        ok++;
        console.log(`+ 已入库：${path.basename(f)} → ${r.document.chunkCount} 块`);
      }
    } catch (err) {
      failed++;
      console.log(`x 失败：${path.basename(f)} —— ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const stats = container.documentService.stats();
  console.log(`\n完成：新增 ${ok}，重复 ${dup}，失败 ${failed}。当前知识库：${stats.documents} 篇文档 / ${stats.chunks} 个文本块。`);
  container.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
