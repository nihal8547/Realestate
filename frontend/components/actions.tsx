'use client';
import { useState } from 'react';
import { type Action, api, type Meta, type Row } from '@/lib/api';
import { FormDialog } from './form';
import { CopyLink, Notice } from './ui';

export type Task = { kind: 'new' } | { kind: 'edit'; row: Row } | { kind: 'delete'; row: Row } | { kind: 'action'; row: Row; action: Action } | { kind: 'bulk'; action: Action; ids: number[] };

/** Every change on a page, from New to Approve, goes through this one dialog. */
export function TaskDialog({ task, meta, onDone, onClose }: { task: Task; meta: Meta; onDone: (r: Row) => void; onClose: () => void }) {
  const base = `r/${meta.key}`;
  const finish = async (work: Promise<Row>) => { onDone(await work); };
  if (task.kind === 'new') return <FormDialog title={`New ${meta.one}`} fields={meta.fields} onSubmit={(v) => finish(api(base, 'POST', v))} onClose={onClose} />;
  if (task.kind === 'bulk') return <FormDialog title={`${task.action.label}: ${task.ids.length} selected`} fields={[]} intro={task.action.confirm ?? 'This is done for every selected record.'} submit={task.action.label} onSubmit={() => finish(api(`${base}/bulk/${task.action.key}`, 'POST', { ids: task.ids }))} onClose={onClose} />;
  const name = String(task.row[meta.name]);
  if (task.kind === 'edit') {
    const fields = meta.fields.filter((f) => !f.createOnly && (!task.row._editable || task.row._editable.includes(f.key)));
    return <FormDialog title={`Edit ${name}`} fields={fields} record={task.row} intro={task.row._editable ? 'Only these fields can still be changed.' : undefined} onSubmit={(v) => finish(api(`${base}/${task.row.id}`, 'PATCH', v))} onClose={onClose} />;
  }
  if (task.kind === 'delete') {
    const verb = task.row._voids ? 'Void' : 'Delete';
    return <FormDialog title={`${verb} ${name}?`} fields={[]} submit={verb} intro={task.row._voids ? 'This record is already in the accounts, so it is voided with a reversing entry and stays in the history.' : meta.deleteText} onSubmit={() => finish(api(`${base}/${task.row.id}`, 'DELETE'))} onClose={onClose} />;
  }
  return <FormDialog title={`${task.action.label}: ${name}`} fields={task.action.fields ?? []} intro={task.action.confirm} submit={task.action.label} onSubmit={(v) => finish(api(`${base}/${task.row.id}/actions/${task.action.key}`, 'POST', v))} onClose={onClose} />;
}

/** Actions that need no question run at once; the rest open a dialog. */
export function useTasks(meta: Meta | null, after: (id?: number) => void) {
  const [task, setTask] = useState<Task | null>(null);
  const [note, setNote] = useState<{ text: string; error?: boolean; link?: string } | null>(null);
  const done = (r: Row) => { setTask(null); setNote({ text: r.message, link: r.link }); after(r.id); };
  const start = async (t: Task) => {
    setNote(null);
    if (t.kind !== 'action' || t.action.confirm || t.action.fields?.length) return setTask(t);
    try { done(await api(`r/${meta!.key}/${t.row.id}/actions/${t.action.key}`, 'POST')); } catch (e) { setNote({ text: (e as Error).message, error: true }); }
  };
  const dialog = task && meta ? <TaskDialog key={JSON.stringify(task)} task={task} meta={meta} onDone={done} onClose={() => setTask(null)} /> : null;
  const notice = note && <Notice error={note.error}>{note.text}{note.link && <CopyLink path={note.link} />}</Notice>;
  return { start, dialog, notice };
}
