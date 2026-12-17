/** Explicit application grants for existing roles; authentication roles stay in the database. */
export const applicationRolePermissions: Partial<
  Record<'owner' | 'member', string[]>
> = {};
