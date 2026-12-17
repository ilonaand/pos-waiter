import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const boundedText = (value, limit = 512) => {
  const bytes = Buffer.from(String(value));
  return bytes
    .subarray(0, limit)
    .toString('utf8')
    .replace(/\uFFFD$/u, '');
};

/** Read-only runtime projection of each registered page, independent of siblings. */
export async function checkPageContracts(directory) {
  const receipt = {
    items: [],
    omitted: 0,
    captions: { items: [], omitted: 0 },
  };
  const absolute = join(directory, 'src/data-pages.ts');
  if (!existsSync(absolute)) return receipt;
  try {
    const require = createRequire(join(directory, 'package.json'));
    const { publicPageDefinition } = await import(
      pathToFileURL(require.resolve('@gdmn/data-ui')).href
    );
    const { dataPages } = await import(pathToFileURL(absolute).href);
    if (!Array.isArray(dataPages))
      throw new Error('Invalid dataPages registration');
    for (const page of dataPages) {
      const pageId = boundedText(page?.id ?? '<unidentified>', 128);
      try {
        if (
          page?.formSource?.form?.components &&
          Array.isArray(page?.design?.fields)
        ) {
          for (const field of page.design.fields) {
            if (!field || typeof field.field !== 'string') continue;
            const component = page.formSource.form.components.find(
              (item) =>
                String(
                  item?.props?.attribute ?? item?.props?.valueVariable ?? ''
                ) === field.field
            );
            if (!component) continue;
            const props = component.props ?? {};
            const candidates = [
              ['label', field.labels, props.label, props.labelSource],
              [
                'placeholder',
                field.placeholders,
                props.placeholder,
                props.placeholderSource,
              ],
            ];
            for (const [caption, locales, literal, owner] of candidates) {
              if (
                !locales ||
                typeof locales !== 'object' ||
                typeof literal !== 'string' ||
                owner !== undefined
              )
                continue;
              const row = {
                code: 'literal_form_caption',
                pageId,
                formPath: boundedText(page.formSource.path, 256),
                field: boundedText(field.field, 128),
                caption,
                locales: Object.keys(locales)
                  .slice(0, 16)
                  .map((value) => boundedText(value, 64)),
              };
              if (
                Buffer.byteLength(
                  JSON.stringify({
                    ...receipt.captions,
                    items: [...receipt.captions.items, row],
                  })
                ) >
                  8 * 1024 ||
                Buffer.byteLength(
                  JSON.stringify({
                    ...receipt,
                    captions: {
                      ...receipt.captions,
                      items: [...receipt.captions.items, row],
                    },
                  })
                ) >
                  15 * 1024
              )
                receipt.captions.omitted++;
              else receipt.captions.items.push(row);
            }
            for (const option of Array.isArray(field.options)
              ? field.options
              : []) {
              const saved = props.options?.find(
                (item) => item.value === option.value
              );
              if (
                !saved ||
                !option.labels ||
                typeof saved.label !== 'string' ||
                saved.labelSource !== undefined
              )
                continue;
              const row = {
                code: 'literal_form_caption',
                pageId,
                formPath: boundedText(page.formSource.path, 256),
                field: boundedText(field.field, 128),
                caption: 'option',
                locales: Object.keys(option.labels)
                  .slice(0, 16)
                  .map((value) => boundedText(value, 64)),
              };
              if (
                Buffer.byteLength(
                  JSON.stringify({
                    ...receipt.captions,
                    items: [...receipt.captions.items, row],
                  })
                ) >
                  8 * 1024 ||
                Buffer.byteLength(
                  JSON.stringify({
                    ...receipt,
                    captions: {
                      ...receipt.captions,
                      items: [...receipt.captions.items, row],
                    },
                  })
                ) >
                  15 * 1024
              )
                receipt.captions.omitted++;
              else receipt.captions.items.push(row);
            }
          }
        }
      } catch {
        // Caption provenance is advisory; a malformed form cannot hide page results.
      }
      let row;
      try {
        publicPageDefinition(page);
        row = { pageId, state: 'valid',
          ...(page.formSource?.path ? { formPath: page.formSource.path } : {}),
          entity: `${page.entity.namespace}:${page.entity.name}`,
          create: page.operations?.create !== false };
      } catch (error) {
        const message = String(error);
        const optional = page?.operations?.createOptionalFields;
        const create = page?.operations?.createFields;
        const excluded =
          Array.isArray(optional) && Array.isArray(create)
            ? optional.filter((name) => !create.includes(name))
            : [];
        row = {
          pageId,
          state: 'invalid',
          reason: message.includes('createOptionalFields')
            ? 'invalid_create_input'
            : page?.formSource
              ? 'invalid_form'
              : 'unknown_contract',
          diagnostic: boundedText(
            `src/data-pages.ts: ${message}${excluded.length ? `; createOptionalFields outside createFields: ${excluded.map((name) => String(name)).join(', ')}` : ''}`
          ),
        };
      }
      if (
        Buffer.byteLength(
          JSON.stringify({ ...receipt, items: [...receipt.items, row] })
        ) >
        15 * 1024
      ) {
        receipt.omitted++;
        continue;
      }
      receipt.items.push(row);
    }
  } catch (error) {
    receipt.catalogueError = boundedText(`src/data-pages.ts: ${String(error)}`);
  }
  return receipt;
}

// Executed in the application process, like check/build. Only propose source edits;
// Builder owns applying them, conflict detection and checked-source checkpoints.
export async function prepareFormSources(directory) {
  const path = 'src/data-pages.ts';
  const absolute = join(directory, path);
  const proposal = { files: [], issues: [] };
  if (!existsSync(absolute)) return proposal;
  const require = createRequire(join(directory, 'package.json'));
  const ts = require('typescript');
  const { recordForm, registeredRecordDesign, resolveRecordReadOnly } =
    await import(pathToFileURL(require.resolve('@gdmn/data-ui')).href);
  const { serializeFormSource, formSourcePath } = await import(
    pathToFileURL(require.resolve('@gdmn/data-ui/server/form-source')).href
  );
  const source = readFileSync(absolute, 'utf8');
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const declaration = tree.statements
    .filter(ts.isVariableStatement)
    .flatMap((statement) => [...statement.declarationList.declarations])
    .find(
      (item) => ts.isIdentifier(item.name) && item.name.text === 'dataPages'
    );
  if (!declaration?.initializer) {
    proposal.issues.push(
      'form_source_not_materialized: src/data-pages.ts has no local dataPages initializer'
    );
    return proposal;
  }
  const { dataPages } = await import(pathToFileURL(absolute).href);
  if (!Array.isArray(dataPages))
    throw new Error('Invalid dataPages registration');
  const bindings = new Map();
  const imports = [];
  let next = 0;
  const unique = (prefix) => {
    let name;
    do name = `${prefix}${next++}`;
    while (source.includes(name));
    return name;
  };
  const schema = unique('GeneratedFormSchema');
  let omittedReadonlyPages = 0;
  for (const page of dataPages) {
    try {
      const resolved = resolveRecordReadOnly(
        page,
        registeredRecordDesign(page)
      );
      if (resolved.adjustedFields.length) {
        if (proposal.issues.length < 64)
          proposal.issues.push(
            `form_readonly_adjusted: ${String(page.id).slice(0, 120)}: ${resolved.adjustedFields.join(', ')}${resolved.omittedFields ? `; ${resolved.omittedFields} further fields` : ''}`
          );
        else omittedReadonlyPages++;
      }
      if (page.formSource) continue;
      const formPath = formSourcePath(`src/forms/${page.id}.form.json`);
      if (
        dataPages.filter(
          (item) =>
            String(item.id).toLowerCase() === String(page.id).toLowerCase()
        ).length !== 1
      )
        throw new Error('duplicate page id');
      if (existsSync(join(directory, formPath)))
        throw new Error(
          'existing form file needs an explicit registration; it was preserved'
        );
      const text = serializeFormSource(recordForm(page, resolved.design));
      const binding = unique('generatedForm');
      imports.push(
        `import ${binding} from ${JSON.stringify('./' + formPath.slice(4))};`
      );
      bindings.set(
        page.id,
        `{ path: ${JSON.stringify(formPath)}, form: ${schema}.parse(${binding}) }`
      );
      proposal.files.push({ path: formPath, text });
    } catch (error) {
      proposal.issues.push(
        `form_source_not_materialized: ${String(page.id).slice(0, 120)}: ${String(error).slice(0, 500)}`
      );
    }
  }
  if (omittedReadonlyPages)
    proposal.issues.push(
      `form_readonly_adjusted: ${omittedReadonlyPages} further pages omitted; inspect their entity and form readonly declarations.`
    );
  if (!bindings.size) return proposal;
  imports.unshift(
    `import { FormDataSchema as ${schema} } from '@gdmn/data-ui/forms/types/index';`
  );
  const initializer = declaration.initializer;
  // Keep literal page registrations visible to the source catalog. For computed
  // registrations, resolve by id without changing the original expression.
  let replacement;
  if (
    ts.isArrayLiteralExpression(initializer) &&
    !initializer.elements.some(ts.isSpreadElement) &&
    initializer.elements.length === dataPages.length
  ) {
    // Replace only the bound expressions. Comments and separators belong to
    // the surrounding registration and can be anchors for subsequent edits.
    let cursor = initializer.getStart(tree);
    replacement = '';
    for (const [index, element] of initializer.elements.entries()) {
      const formSource = bindings.get(dataPages[index].id);
      if (!formSource) continue;
      replacement += source.slice(cursor, element.getStart(tree));
      replacement += `{ ...(${element.getText(tree)}), formSource: ${formSource} }`;
      cursor = element.end;
    }
    replacement += source.slice(cursor, initializer.end);
  } else {
    const sources = unique('generatedFormSources');
    imports.push(
      `const ${sources}: Record<string, {path: string; form: ReturnType<typeof ${schema}.parse>}> = {\n${[...bindings].map(([id, value]) => `${JSON.stringify(id)}: ${value}`).join(',\n')}\n};`
    );
    replacement = `(${initializer.getText(tree)}).map(page => page.formSource || !${sources}[page.id] ? page : ({ ...page, formSource: ${sources}[page.id] }))`;
  }
  proposal.files.push({
    path,
    text:
      imports.join('\n') +
      '\n' +
      source.slice(0, initializer.getStart(tree)) +
      replacement +
      source.slice(initializer.end),
  });
  return proposal;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const receipt = process.argv[2];
  if (!receipt) throw new Error('A proposal receipt path is required');
  let proposal;
  try {
    proposal =
      process.argv[3] === '--check-page-contracts'
        ? await checkPageContracts(process.cwd())
        : await prepareFormSources(process.cwd());
  } catch (error) {
    // A usable application remains available for manual testing even if its
    // custom registration cannot be materialized. Report the limitation.
    proposal =
      process.argv[3] === '--check-page-contracts'
        ? { items: [], omitted: 0, catalogueError: boundedText(String(error)) }
        : {
            files: [],
            issues: [
              `form_source_not_materialized: ${String(error).slice(0, 2000)}`,
            ],
          };
  }
  const text = JSON.stringify(proposal);
  if (Buffer.byteLength(text) > 2 * 1024 * 1024)
    throw new Error('Form proposal exceeds 2 MiB');
  mkdirSync(dirname(receipt), { recursive: true });
  writeFileSync(receipt, text);
}
