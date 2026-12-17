import { readFile, writeFile, mkdir, unlink, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { prepareFormSources } from './prepare-form-sources.mjs';

// An explicit developer command. Application startup never rewrites source.
const root = process.cwd();
const registration = resolve(root, 'src/data-pages.ts');
let original;
try {
  original = await readFile(registration, 'utf8');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const proposal = await prepareFormSources(root);
const written = [];
const temporary = resolve(root, `src/.data-pages-forms-${randomUUID()}.tmp`);
try {
  if (proposal.files.length) {
    if ((await readFile(registration, 'utf8')) !== original)
      throw Error(
        'The page registration changed during preparation. Its source was preserved; run preparation again.'
      );
    for (const file of proposal.files.filter(
      (file) => file.path !== 'src/data-pages.ts'
    )) {
      if (
        !/^src\/forms\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.form\.json$/u.test(
          file.path
        )
      )
        throw Error('Invalid form source path');
      const absolute = resolve(root, file.path);
      await mkdir(dirname(absolute), { recursive: true });
      await writeFile(absolute, file.text, { encoding: 'utf8', flag: 'wx' });
      written.push(file);
    }
    const next = proposal.files.find(
      (file) => file.path === 'src/data-pages.ts'
    );
    if (!next) throw Error('Missing form registration');
    await writeFile(temporary, next.text, { encoding: 'utf8', flag: 'wx' });
    if ((await readFile(registration, 'utf8')) !== original)
      throw Error(
        'The page registration changed during preparation. Its source was preserved; run preparation again.'
      );
    await rename(temporary, registration);
    written.push(next);
  }
} catch (error) {
  for (const file of written.filter(
    (file) => file.path !== 'src/data-pages.ts'
  )) {
    const absolute = resolve(root, file.path);
    if ((await readFile(absolute, 'utf8')) === file.text)
      await unlink(absolute);
  }
  throw error;
} finally {
  await unlink(temporary).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
}
const receipt = {
  written: written.map((file) => file.path),
  issues: proposal.issues,
  omittedFiles: 0,
  omittedIssues: 0,
};
while (Buffer.byteLength(JSON.stringify(receipt)) > 16000) {
  if (receipt.issues.length) {
    receipt.issues.pop();
    receipt.omittedIssues++;
  } else {
    receipt.written.pop();
    receipt.omittedFiles++;
  }
}
console.log(
  JSON.stringify({
    ...receipt,
    ...(receipt.omittedFiles || receipt.omittedIssues
      ? {
          truncated: true,
          remedy:
            'Inspect the source diff and narrow the page registrations to review remaining preparation results.',
        }
      : {}),
  })
);
