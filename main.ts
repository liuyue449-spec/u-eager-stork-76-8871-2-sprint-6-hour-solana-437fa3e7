// Stork Sprint: 6-hour Solana memecoin paper-trading bot (agent-fun/replay/v2).
//
// The grader runs `node /bot/main.ts`. The bot talks the replay protocol on
// stdin/stdout through the vendored SDK shim (vendor/makefun-bot.ts, a
// byte-identical copy of the kit's sdk/ts/makefun-bot.ts); the strategy lives in
// strategy.ts. Paper trading only: no real money, no wallet, no network.
//
// After the replay ends, a small run summary is written to
// $MAKEFUN_OUTPUT_DIR/run-summary.json (default ./output), best effort: if the
// directory cannot be written the bot still exits cleanly, and the summary never
// touches the protocol stream, so it cannot change the graded action log.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS, STATS } from './strategy.ts';

const result = await runBot(createStrategy(DEFAULT_PARAMS));

const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? './output';
try {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    join(outDir, 'run-summary.json'),
    JSON.stringify(
      {
        bot: 'stork-sprint',
        protocol: 'agent-fun/replay/v2',
        batches: result.batches,
        finalCashLamports: result.state.cash.toString(),
        doneReason: result.done.reason,
        closedTrades: STATS,
      },
      null,
      2,
    ) + '\n',
  );
} catch {
  // Summary output is optional; a failure here must not fail the run.
}
