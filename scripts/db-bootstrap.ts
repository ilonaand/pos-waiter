import { command } from './command';
import { bootstrapDatabase } from '../src/server/setup';
import { selectLocale } from '../src/i18n/dictionaries';
void command(async () => {
  await bootstrapDatabase();
  console.log(
    selectLocale(process.env.STARTER_LOCALE) === 'ru'
      ? 'Схемы, индексы и начальные записи готовы. Существующие данные сохранены.'
      : 'Schemas, indexes and initial records are ready. Existing data was preserved.'
  );
});
