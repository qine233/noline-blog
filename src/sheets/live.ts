import type { Op } from './doc.js';

export interface Member {
  clientId: string;
  name: string;
  color: string;
  selection?: { tab: string; a1: string; to?: string };
  at: number;
}

export type ServerEvent =
  | { t: 'hello'; clientId: string; rev: number; members: Member[] }
  | { t: 'ops'; clientId: string; name: string; ops: Op[]; rev: number }
  | { t: 'presence'; members: Member[] }
  | { t: 'snapshot'; rev: number; reason: string }
  | { t: 'revision'; rev: number; label: string; source: string }
  | { t: 'visibility'; visibility: 'private' | 'public' }
  | { t: 'deleted' };

const PALETTE = ['#0a5bd0', '#1f7a4d', '#6b3fa0', '#0f6f74', '#b0245e', '#8a5000', '#4b5563'];

export function colorFor(clientId: string): string {
  let h = 0;
  for (let i = 0; i < clientId.length; i++) h = (h * 31 + clientId.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

interface Channel {
  members: Map<string, { member: Member; send: (ev: ServerEvent) => void }>;
}

const channels = new Map<string, Channel>();

function channel(sheetId: string): Channel {
  let ch = channels.get(sheetId);
  if (!ch) {
    ch = { members: new Map() };
    channels.set(sheetId, ch);
  }
  return ch;
}

function presence(sheetId: string): Member[] {
  const ch = channels.get(sheetId);
  if (!ch) return [];
  return [...ch.members.values()].map((m) => m.member);
}

function announce(sheetId: string, except?: string): void {
  const ch = channels.get(sheetId);
  if (!ch) return;
  const event: ServerEvent = { t: 'presence', members: presence(sheetId) };
  for (const [id, m] of ch.members) if (id !== except) m.send(event);
}

export function subscribe(
  sheetId: string,
  clientId: string,
  name: string,
  send: (ev: ServerEvent) => void,
  rev: number,
): () => void {
  const ch = channel(sheetId);
  const member: Member = { clientId, name, color: colorFor(clientId), at: Date.now() };
  ch.members.set(clientId, { member, send });
  send({ t: 'hello', clientId, rev, members: presence(sheetId) });
  announce(sheetId, clientId);

  return () => {
    const current = channels.get(sheetId);
    if (!current) return;
    current.members.delete(clientId);
    if (!current.members.size) channels.delete(sheetId);
    else announce(sheetId);
  };
}

export function heartbeat(sheetId: string, clientId: string): void {
  const entry = channels.get(sheetId)?.members.get(clientId);
  if (entry) entry.member.at = Date.now();
}

export function setSelection(sheetId: string, clientId: string, selection?: Member['selection']): void {
  const entry = channels.get(sheetId)?.members.get(clientId);
  if (!entry) return;
  entry.member.selection = selection;
  entry.member.at = Date.now();
  announce(sheetId, clientId);
}

export function broadcastOps(sheetId: string, ops: Op[], rev: number, from: { clientId: string; name: string }): void {
  broadcast(sheetId, { t: 'ops', clientId: from.clientId, name: from.name, ops, rev }, from.clientId);
}

export function broadcast(sheetId: string, event: ServerEvent, except?: string): void {
  const ch = channels.get(sheetId);
  if (!ch) return;
  for (const [id, m] of ch.members) if (id !== except) m.send(event);
}

export function liveCount(sheetId: string): number {
  return channels.get(sheetId)?.members.size ?? 0;
}

export function liveSheets(): { sheetId: string; members: Member[] }[] {
  return [...channels.entries()].map(([sheetId, ch]) => ({ sheetId, members: [...ch.members.values()].map((m) => m.member) }));
}

// Clients that stop sending heartbeats are dropped so the member list stays honest.
const sweeper = setInterval(() => {
  const cutoff = Date.now() - 90_000;
  for (const [sheetId, ch] of channels) {
    let changed = false;
    for (const [id, entry] of ch.members) {
      if (entry.member.at < cutoff) {
        ch.members.delete(id);
        changed = true;
      }
    }
    if (!ch.members.size) channels.delete(sheetId);
    else if (changed) announce(sheetId);
  }
}, 30_000);
sweeper.unref?.();
