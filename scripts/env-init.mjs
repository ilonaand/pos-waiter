import { initializeEnvironment } from './environment.mjs';
try {
  const result = await initializeEnvironment(process.cwd());
  console.log(
    result.created
      ? 'Created .env.local / Создан .env.local. Configure MongoDB / Настройте MongoDB.'
      : '.env.local already exists and was preserved / Существующий .env.local сохранён.'
  );
} catch {
  console.error(
    'Environment setup failed / Не удалось создать настройки. Check app.manifest.yaml and directory permissions / Проверьте манифест и доступ к каталогу.'
  );
  process.exitCode = 1;
}
