import { command } from './command';
import { applyDatabaseStructure } from '../src/server/setup';
void command(async () => {
  console.log(JSON.stringify(await applyDatabaseStructure()));
});
