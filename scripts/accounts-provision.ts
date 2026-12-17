import { command } from './command';
import { provisionInitialAccounts } from '../src/server/initialAccounts';
import { AppError } from '../src/server/errors';
await command(async () => {
  const payload = process.env.STARTER_INITIAL_ACCOUNTS_SECRET;
  delete process.env.STARTER_INITIAL_ACCOUNTS_SECRET;
  if (!payload || Buffer.byteLength(payload, 'utf8') > 4096)
    throw new AppError('invalid_input', 400);
  let input: unknown;
  try {
    input = JSON.parse(payload);
  } catch {
    throw new AppError('invalid_input', 400);
  }
  await provisionInitialAccounts(input);
  console.log(
    process.env.STARTER_LOCALE === 'ru'
      ? 'Начальные учётные записи созданы.'
      : 'Initial accounts created.'
  );
});
