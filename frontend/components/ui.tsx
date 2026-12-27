'use client';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { type Column, type Row, show } from '@/lib/api';
import { Icon } from './icon';

const TONES: Record<string, string> = {
  green: 'Charged,Active,Full,Occupied,Paid,Approved,Registered,Won,Done,Completed,Read,Tenant', red: 'Rejected,Open,Overdue,Payment overdue,Failed,High,Lost,Blocked,Expired,Under repair,Invoice void',
  amber: 'Invited,Not charged,On next rent invoice,Has vacancy,Vacant,Agreement due,Leaving soon,Expiring soon,Partially paid,Pending approval,To register,Viewing booked,Negotiation,In progress,Waiting for parts,Unpaid,Liability,Queued', blue: 'Sent,New,Today,Delivered,Sending,Asset,New contact,Assigned',
};
const tone = (v: string) => Object.keys(TONES).find((t) => TONES[t].split(',').includes(v)) ?? 'gray';
export const Chip = ({ value }: { value: string }) => <span className={`chip ${tone(value)}`}>{value}</span>;

export function Cell({ column: c, row }: { column: Column; row: Row }) {
  const v = row[c.key];
  const main = c.type === 'chip' ? (v ? <Chip value={String(v)} /> : null) : <span className={v === null || v === '' ? 'muted' : undefined}>{show(v, c.type)}</span>;
  const sub = c.sub && row[c.sub] ? <span className="sub">{c.sub === 'phone' ? `+${row[c.sub]}` : c.sub === 'time' ? String(row[c.sub]).slice(0, 5) : `${c.sub === 'register_by' ? 'by ' : ''}${show(row[c.sub], c.subType)}`}</span> : null;
  return <>{main}{sub}</>;
}
export const isNumber = (c: Column) => c.type === 'money' || c.type === 'number';

/** The browser's own modal dialog: it keeps focus inside and closes with Escape. */
export function Dialog({ title, side, onClose, children }: { title: string; side?: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className={side ? 'drawer' : 'modal'} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <header><h2>{title}</h2><button type="button" className="btn icon" aria-label="Close" onClick={onClose}><Icon name="close" /></button></header>
      {children}
    </dialog>
  );
}
export const Notice = ({ error, children }: { error?: boolean; children: ReactNode }) => <p role={error ? 'alert' : 'status'} className={`notice ${error ? 'bad' : 'good'}`}>{children}</p>;

/** A link the Admin passes on by hand, such as an invitation. */
export function CopyLink({ path }: { path: string }) {
  const url = window.location.origin + path;
  const [copied, setCopied] = useState(false);
  return <span className="copy"><input readOnly aria-label="Link" value={url} onFocus={(e) => e.target.select()} /><button type="button" className="btn" onClick={() => navigator.clipboard?.writeText(url).then(() => setCopied(true), () => {})}>{copied ? 'Copied' : 'Copy'}</button></span>;
}
