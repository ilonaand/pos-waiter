import { isServerAuditAttribute, type Entity } from '@gdmn/db-er';

type AuditDocument = { set(name: string, value: unknown): void };

/** Stamp only the declared system audit fields on an authenticated server write. */
export function stampDataPageAudit(
  doc: AuditDocument,
  entity: Pick<Entity, 'attributes'>,
  actorId: string,
  create: boolean,
  at = new Date()
) {
  const stamp = (name: string, value: unknown) => {
    const attr = entity.attributes[name];
    if (isServerAuditAttribute(name, attr))
      doc.set(name, value);
  };
  if (create) {
    stamp('createdBy', actorId);
    stamp('createdAt', at);
  }
  stamp('updatedBy', actorId);
  stamp('updatedAt', at);
}

/** Same contract for application-owned writes outside a standard data page. */
export const stampSystemAudit = stampDataPageAudit;
