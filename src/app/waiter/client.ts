export async function query<T>(params: Record<string, string>): Promise<T> {
  return read(await fetch(`/api/waiter?${new URLSearchParams(params)}`, { cache: 'no-store' }));
}
export async function command<T>(action: string, input: object): Promise<T> {
  return read(await fetch('/api/waiter', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, input }) }));
}
async function read<T>(response: Response): Promise<T> {
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Не удалось выполнить действие.');
  return result;
}
