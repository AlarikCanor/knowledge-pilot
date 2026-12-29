/**
 * cli/ask.ts —— 命令行提问
 *
 * 用法：
 *   npm run ask -- "报销标准是多少？"
 *   npm run ask -- --session ses_xxx "那出差呢？"
 */

import { loadConfig } from '../config.js';
import { createContainer } from '../container.js';

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  let sessionId: string | undefined;
  const words: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--session' && argv[i + 1]) {
      sessionId = argv[++i];
    } else {
      words.push(argv[i]);
    }
  }

  const question = words.join(' ').trim();
  if (!question) {
    console.log('用法：npm run ask -- "你的问题"');
    process.exit(1);
  }

  const container = createContainer(loadConfig());
  try {
    const result = await container.chatService.ask(question, sessionId);
    console.log(`\n${result.answer}\n`);
    if (result.citations.length > 0) {
      console.log('参考来源：');
      for (const c of result.citations) {
        console.log(`  [${c.ref}] ${c.filename}（第 ${c.idx + 1} 块，score=${c.score.toFixed(4)}）`);
      }
    }
    console.log(`\n（会话：${result.sessionId}；提供方：${result.provider}/${result.model}；步骤：${result.steps.length}）`);
  } finally {
    container.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
