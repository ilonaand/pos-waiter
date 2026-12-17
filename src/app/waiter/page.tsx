import { redirect } from 'next/navigation';
import { publicError } from '@/server/errors';
import { actorFor, store, WaiterError } from '@/server/waiter/store';
import { Waiter } from './workspace';
import './waiter.css';

export default async function WaiterPage() {
  try {
    const s = await store();
    const actor = await actorFor(s);
    const rows = await s.points.find({ disabled: { $ne: true } }).select('name type').sort({ name: 1 }).lean();
    return <Waiter user={{ name: actor.name, isAdmin: actor.admin }} points={rows.map((point) => ({ id: String(point._id), name: point.name, type: point.type }))} />;
  } catch (error) {
    if (publicError(error).status === 401) redirect('/waiter/sign-in');
    return <main className="waiter-app waiter-login"><section className="w-panel"><h1>Рабочее место официанта</h1><p role="alert">{error instanceof WaiterError ? error.message : 'Не удалось открыть рабочее место. Обновите страницу.'}</p><a href="/waiter">Попробовать снова</a></section></main>;
  }
}
