import { parseArgs } from 'node:util';
import { command } from './command';
import { createOwner } from '../src/server/setup';
import { AppError } from '../src/server/errors';
import { selectLocale } from '../src/i18n/dictionaries';
async function maskedPassword(label: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new AppError('invalid_input', 400);
  const input = process.stdin;
  const previousRaw = input.isRaw;
  process.stdout.write(label);
  input.setRawMode(true);
  input.resume();
  input.setEncoding('utf8');
  let password = '';
  try {
    return await new Promise((resolve, reject) => {
      const onData = (chunk: string) => {
        for (const character of chunk) {
          if (character === '\u0003') {
            done();
            reject(new AppError('invalid_input', 400));
            return;
          }
          if (character === '\r' || character === '\n') {
            done();
            resolve(password);
            return;
          }
          if (character === '\u007f' || character === '\b') {
            if (password) {
              password = [...password].slice(0, -1).join('');
              process.stdout.write('\b \b');
            }
          } else if (character >= ' ') {
            password += character;
            process.stdout.write('*');
            if (Buffer.byteLength(password) > 4096) {
              done();
              reject(new AppError('invalid_input', 400));
              return;
            }
          }
        }
      };
      const done = () => input.removeListener('data', onData);
      input.on('data', onData);
    });
  } finally {
    input.setRawMode(previousRaw);
    input.pause();
    process.stdout.write('\n');
    password = '';
  }
}
void command(async () => {
  const locale = selectLocale(process.env.STARTER_LOCALE);
  let email: string | undefined;
  try {
    email =
      parseArgs({ options: { email: { type: 'string' } } }).values.email ??
      process.env.STARTER_OWNER_EMAIL;
  } catch {
    throw new AppError('invalid_input', 400);
  }
  if (!email) {
    console.error(
      locale === 'ru'
        ? 'Укажите --email или STARTER_OWNER_EMAIL. Пароль: скрытый ввод либо STARTER_OWNER_PASSWORD.'
        : 'Supply --email or STARTER_OWNER_EMAIL. Password: masked prompt or STARTER_OWNER_PASSWORD.'
    );
    throw new AppError('invalid_input', 400);
  }
  const password =
    process.env.STARTER_OWNER_PASSWORD ??
    (await maskedPassword(
      locale === 'ru' ? 'Пароль владельца: ' : 'Owner password: '
    ));
  const result = await createOwner({ email, password });
  console.log(
    locale === 'ru'
      ? result === 'created'
        ? 'Владелец создан.'
        : 'Владелец уже существует; пароль сохранён.'
      : result === 'created'
        ? 'Owner created.'
        : 'Owner already exists; its password was preserved.'
  );
});
