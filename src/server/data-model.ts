import { resolveDataModelModules, type DataModelModule } from '@gdmn/db-er';
import { entities as starterEntities } from './entities';
import owned from './owned-data-model.json';
import { dataModel as module0 } from "@local/model-cd0ceeec0307c2c64e2d5cdc913a3e5d";
export const domainModules: DataModelModule[] = [module0];
const local = owned as unknown as DataModelModule;
export const entities = resolveDataModelModules([{ ...local, dependencies: [...domainModules, ...local.dependencies], entities: [...starterEntities, ...local.entities] }]).entities;
