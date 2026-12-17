import { ZodEntity, type Entity } from '@gdmn/db-er';
import { themePreferences, type ThemePreference } from '@gdmn/user-profile';
import type { Types } from 'mongoose';
import type { Locale } from '../i18n/dictionaries';
export interface User {
  _id: Types.ObjectId;
  email: string;
  passwordHash: string;
  name?: string;
  pinHash?: string;
  pinLookupKey?: string;
  pinUpdatedAt?: Date;
  pinFailedAttempts?: number;
  pinLastFailedAt?: Date;
  roleIds: Types.ObjectId[];
  createdAt: Date;
  defaultScreen?: string | null;
}
export interface Role {
  _id: Types.ObjectId;
  key: string;
  permissions: string[];
  name?: string;
  description?: string;
  order?: number;
  defaultScreen?: string | null;
}
export interface UserSetting {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  locale: Locale;
  homeMessage: string;
  theme?: ThemePreference;
  uiLocale?: string;
  pagePreferences?: Record<string, string>;
  navigationPreferences?: string;
}
export interface AppSetting {
  _id: Types.ObjectId;
  key: string;
  value: string;
}
const definitions: Entity[] = [
  {
    namespace: 'starter',
    name: 'User',
    indexes: [
      {
        fields: { pinLookupKey: 1 },
        options: {
          unique: true,
          name: 'user_pinLookupKey_unique',
          partialFilterExpression: {
            pinLookupKey: { $exists: true, $type: 'string', $gt: '' },
          },
        },
      },
    ],
    attributes: {
      _id: { type: 'objectid', required: true },
      email: { type: 'string', required: true, maxlength: 254, unique: true },
      passwordHash: { type: 'string', required: true, visibility: 'private' },
      name: { type: 'string', maxlength: 40 },
      pinHash: { type: 'string', visibility: 'private' },
      pinLookupKey: { type: 'string', visibility: 'private' },
      pinUpdatedAt: { type: 'timestamp', visibility: 'private' },
      pinFailedAttempts: {
        type: 'number',
        integer: true,
        min: 0,
        visibility: 'private',
      },
      pinLastFailedAt: { type: 'timestamp', visibility: 'private' },
      roleIds: { type: 'array', of: 'objectid', required: true },
      createdAt: { type: 'date', required: true },
      defaultScreen: { type: 'string', nullable: true, maxlength: 2048 },
    },
  },
  {
    namespace: 'starter',
    name: 'Role',
    attributes: {
      _id: { type: 'objectid', required: true },
      key: {
        type: 'string',
        required: true,
        unique: true,
      },
      permissions: { type: 'array', of: 'string', required: true },
      name: { type: 'string', maxlength: 160 },
      description: { type: 'string', maxlength: 2000 },
      order: { type: 'number', min: 0, max: 100000 },
      defaultScreen: { type: 'string', nullable: true, maxlength: 2048 },
    },
  },
  {
    namespace: 'starter',
    name: 'UserSetting',
    attributes: {
      _id: { type: 'objectid', required: true },
      userId: { type: 'objectid', required: true, unique: true },
      locale: { type: 'string', required: true, enum: ['en', 'ru'] },
      homeMessage: { type: 'string', default: '', maxlength: 160 },
      theme: { type: 'string', enum: [...themePreferences] },
      uiLocale: { type: 'string' },
      pagePreferences: { type: 'map', of: 'string' },
      navigationPreferences: { type: 'string', maxlength: 32768 },
    },
  },
  {
    namespace: 'starter',
    name: 'AppSetting',
    attributes: {
      _id: { type: 'objectid', required: true },
      key: { type: 'string', required: true, unique: true },
      value: { type: 'string', required: true, maxlength: 120 },
    },
  },
];
export const entities = definitions.map((entity) => ZodEntity.parse(entity));
export const memberPermissions = [
  'entity/starter:UserSetting/read/allow',
  'entity/starter:UserSetting/write/allow',
  'entity/starter:AppSetting/read/allow',
];
export const ownerPermissions = [
  ...memberPermissions,
  'entity/starter:AppSetting/write/allow',
  'entity/starter:PageDesign/write/allow',
];
