import 'server-only';
import { ZodError } from 'zod';
import {
  checkedDesign,
  registeredRecordDesign,
  type DataPageDefinition,
  type DesignSnapshot,
  type DesignAccess,
} from '@gdmn/data-ui';
import {
  readFormSource,
  saveFormSource,
  writableFormSource,
  FormSourceError,
} from '@gdmn/data-ui/server/form-source';
import { AppError } from './errors';

export async function sourceDesign(page: DataPageDefinition): Promise<{
  snapshot: DesignSnapshot<string | null>;
  writable: boolean;
  access: DesignAccess;
}> {
  const built = checkedDesign(page, registeredRecordDesign(page));
  const path = page.formSource?.path;
  const context =
    process.env.NODE_ENV === 'development' ? 'development' : 'production';
  const reason =
    context === 'production'
      ? 'production'
      : !path
        ? 'source_missing'
        : !(await writableFormSource(process.cwd(), path))
          ? 'source_readonly'
          : undefined;
  if (reason || !path)
    return {
      snapshot: { revision: null, design: built },
      writable: false,
      access: { enabled: false, context, reason: reason ?? 'source_missing' },
    };
  try {
    const current = await readFormSource(process.cwd(), path);
    return {
      snapshot: {
        revision: current.revision,
        design: checkedDesign(page, {
          fields: page.design.fields,
          form: current.form,
        }),
      },
      writable: true,
      access: { enabled: true, context },
    };
  } catch (error) {
    throw sourceError(error);
  }
}
function sourceError(error: unknown) {
  if (
    error instanceof ZodError ||
    (error instanceof Error && error.message === 'invalid_input')
  )
    return new AppError('invalid_form_source', 400);
  return error instanceof FormSourceError
    ? new AppError(
        error.code,
        error.code === 'form_source_conflict'
          ? 409
          : error.code === 'form_source_too_large'
            ? 413
            : 400
      )
    : error;
}
export async function saveSourceDesign(
  page: DataPageDefinition,
  raw: unknown
): Promise<DesignSnapshot<string | null>> {
  if (
    process.env.NODE_ENV !== 'development' ||
    !page.formSource ||
    !(await writableFormSource(process.cwd(), page.formSource.path))
  )
    throw new AppError('form_source_readonly', 403);
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.keys(raw).some((key) => !['revision', 'design'].includes(key))
  )
    throw new AppError('invalid_input', 400);
  const value = raw as DesignSnapshot<string | null>;
  if (
    typeof value.revision !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(value.revision)
  )
    throw new AppError('invalid_input', 400);
  try {
    const design = checkedDesign(page, value.design);
    // A visual save may change the component tree, never the server's binding/default contract.
    if (
      !design.form ||
      JSON.stringify(design.fields) !==
        JSON.stringify(checkedDesign(page, registeredRecordDesign(page)).fields)
    )
      throw new AppError('invalid_input', 400);
    const saved = await saveFormSource(
      process.cwd(),
      page.formSource.path,
      value.revision,
      design.form
    );
    return {
      revision: saved.revision,
      design: { fields: design.fields, form: saved.form },
    };
  } catch (error) {
    throw sourceError(error);
  }
}
