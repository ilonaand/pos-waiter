import { resolveDataModelModules, type DataModelModule } from '@gdmn/db-er';
import { entities as starterEntities } from './entities';
import owned from './owned-data-model.json';

// Application-owned composition. Installing a module updates this entry explicitly.
export const domainModules: DataModelModule[] = [];
const local = owned as unknown as DataModelModule;
export const entities =
  domainModules.length || local.entities.length || local.dependencies.length
    ? resolveDataModelModules([
        {
          ...local,
          dependencies: [...domainModules, ...local.dependencies],
          entities: [...starterEntities, ...local.entities],
        },
      ]).entities
    : starterEntities;
