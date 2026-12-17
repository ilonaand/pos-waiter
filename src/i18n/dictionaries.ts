export const locales = ['en', 'ru'] as const;
export type Locale = (typeof locales)[number];
export function selectLocale(value: unknown, fallback: Locale = 'en'): Locale {
  return value === undefined || value === null
    ? fallback
    : value === 'ru'
      ? 'ru'
      : 'en';
}
const en = {
  login: 'Log in',
  signup: 'Create account',
  logout: 'Log out',
  email: 'Email',
  password: 'Password',
  passwordHint:
    'At least 12 characters, at most 72 UTF-8 bytes. Spaces are allowed.',
  signupHint:
    'Create a member account. Email verification is not included in this local starter.',
  haveAccount: 'Already have an account?',
  needAccount: 'Need an account?',
  language: 'Language',
  home: 'Your home',
  choosePage: 'Choose a page to begin.',
  noScreens: 'No screens available.',
  chooseStartup: 'Choose a startup screen',
  privateMessage: 'Your private home message',
  save: 'Save',
  saved: 'Saved',
  appName: 'Application display name',
  memberHint: 'Only an owner can change the application name.',
  busy: 'Working…',
  retry: 'Try again',
  setupTitle: 'Application setup needs attention',
  errors: {
    rights_chat_input:
      'The proposed rights operation is invalid. Ask the assistant to inspect the selected role or user and retry.',
    rights_target_required: 'Select a role or user to inspect.',
    rights_target_missing:
      'The selected role or user is unavailable. Refresh the rights screen.',
    rights_target_ambiguous:
      'Several roles or users have that name. Select the intended one on the rights screen.',
    rights_subject_required: 'Select a permission cell to inspect.',
    rights_role_assigned: 'Unassign this role from users before deleting it.',
    rights_snapshot_limit:
      'The rights screen exceeds its limit of 200 roles, 500 users or 2 MiB of settings.',
    invalid_input:
      'Check the email, password or setting. Unknown fields are not accepted.',
    invalid_credentials: 'The email or password is incorrect.',
    session_missing:
      'Could not start a session. Check that cookies are allowed for this site and try logging in again.',
    duplicate_email: 'An account with this email already exists.',
    unauthenticated: 'Log in to continue.',
    forbidden: 'Your current role does not allow this operation.',
    foreign_origin:
      'Open this application at its configured address and try again.',
    configuration:
      'Configure this app’s MONGODB_URI, MONGODB_DATABASE, NEXTAUTH_URL and NEXTAUTH_SECRET in .env.local.',
    setup_required:
      'Run pnpm run db:bootstrap from this application directory, then try again.',
    database_unavailable:
      'The app cannot reach its database. Check its MongoDB configuration and retry.',
    database_conflict:
      'The database rejected this change. Check the declared schema and indexes before retrying.',
    owner_conflict:
      'This email belongs to a member. Choose a different owner email.',
    internal_error: 'The request could not be completed. Try again.',
  },
};
const ru: typeof en = {
  login: 'Войти',
  signup: 'Создать аккаунт',
  logout: 'Выйти',
  email: 'Электронная почта',
  password: 'Пароль',
  passwordHint:
    'Не менее 12 символов, не более 72 байт UTF-8. Пробелы разрешены.',
  signupHint:
    'Создаётся аккаунт участника. Подтверждение почты не входит в этот локальный шаблон.',
  haveAccount: 'Уже есть аккаунт?',
  needAccount: 'Нужен аккаунт?',
  language: 'Язык',
  home: 'Ваша главная страница',
  choosePage: 'Выберите страницу для начала работы.',
  noScreens: 'Нет доступных страниц.',
  chooseStartup: 'Выберите начальный экран',
  privateMessage: 'Ваше личное сообщение',
  save: 'Сохранить',
  saved: 'Сохранено',
  appName: 'Название приложения',
  memberHint: 'Название приложения может менять только владелец.',
  busy: 'Выполняется…',
  retry: 'Повторить',
  setupTitle: 'Нужно настроить приложение',
  errors: {
    rights_chat_input:
      'Предложенная операция с правами некорректна. Попросите помощника проверить выбранную роль или пользователя и повторите запрос.',
    rights_target_required: 'Выберите роль или пользователя для проверки.',
    rights_target_missing:
      'Выбранная роль или пользователь недоступны. Обновите экран прав.',
    rights_target_ambiguous:
      'Это имя есть у нескольких ролей или пользователей. Выберите нужную запись на экране прав.',
    rights_subject_required: 'Выберите ячейку прав для проверки.',
    invalid_input:
      'Проверьте почту, пароль или настройку. Неизвестные поля не допускаются.',
    rights_role_assigned: 'Снимите эту роль с пользователей перед удалением.',
    rights_snapshot_limit:
      'Превышен предел экрана прав: 200 ролей, 500 пользователей или 2 МиБ настроек.',
    invalid_credentials: 'Неверная почта или пароль.',
    session_missing:
      'Не удалось начать сеанс. Проверьте, разрешены ли cookie для этого сайта, и попробуйте войти снова.',
    duplicate_email: 'Аккаунт с такой почтой уже существует.',
    unauthenticated: 'Войдите, чтобы продолжить.',
    forbidden: 'Текущая роль не разрешает эту операцию.',
    foreign_origin:
      'Откройте приложение по настроенному адресу и повторите попытку.',
    configuration:
      'Настройте MONGODB_URI, MONGODB_DATABASE, NEXTAUTH_URL и NEXTAUTH_SECRET этого приложения в .env.local.',
    setup_required:
      'В каталоге этого приложения выполните pnpm run db:bootstrap и повторите попытку.',
    database_unavailable:
      'Нет связи с базой данных приложения. Проверьте настройки MongoDB и повторите попытку.',
    database_conflict:
      'База данных отклонила изменение. Проверьте схему и индексы перед повторной попыткой.',
    owner_conflict:
      'Эта почта принадлежит участнику. Выберите другую почту владельца.',
    internal_error: 'Не удалось выполнить запрос. Повторите попытку.',
  },
};
export const dictionaries = { en, ru };
export type ErrorCode = keyof typeof en.errors;
export type ApplicationErrorTexts = Partial<
  Record<Locale, Record<string, string>>
>;
export function errorText(
  code: unknown,
  locale: Locale,
  application?: ApplicationErrorTexts
) {
  const errors = dictionaries[locale].errors;
  if (typeof code !== 'string') return errors.internal_error;
  if (Object.hasOwn(errors, code)) return errors[code as ErrorCode];
  const custom = application?.[locale];
  return custom &&
    Object.hasOwn(custom, code) &&
    typeof custom[code] === 'string' &&
    custom[code].trim()
    ? custom[code]
    : errors.internal_error;
}
