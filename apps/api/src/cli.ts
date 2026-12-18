// SPDX-License-Identifier: AGPL-3.0-or-later
import { describeError } from './common/describe-error.js';

/**
 * `equipment-setup` is handled before `load-env` and `AppModule`.
 * Importing those starts Redis, queue workers and the full encryption
 * env check. The wizard reads a `.env` file through `loadEnvFile` only:
 * no override of existing variables, no `loadEnv`, no Redis.
 */
async function main(): Promise<void> {
  const [, , cmd, ...rest] = process.argv;
  if (cmd === 'equipment-setup') {
    const { loadEnvFile } = await import('./load-env-file.js');
    loadEnvFile();
    const { runEquipmentSetup } = await import('./cli/equipment-setup.js');
    process.exit(await runEquipmentSetup({ argv: rest }));
  }

  await import('./load-env.js');
  const { bootstrapNestCli } = await import('./cli-nest.js');
  await bootstrapNestCli();
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(`CLI error: ${describeError(err)}`);
  process.exit(1);
});
