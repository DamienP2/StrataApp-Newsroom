// L'envoi en régie : un récapitulatif en lecture seule avant d'envoyer (calculé par le serveur,
// comme l'envoi), puis le journal des changements partis depuis (chaque changement suit tout seul).
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ban, Box, ChevronDown, List, RefreshCw, Send as SendIcon, Server, VolumeX, X } from 'lucide-react';
import { Modal, locale, t, toast } from '@strata/ui';
import { api } from './api';
import { can, roomNames, send, useLive, type Rundown, type Story } from './live';
import { elKind } from './mos';
import { says, type Entry } from './History';
import { EL } from './Elements';
import { pluginIcon } from './Plugins';
import { fmt } from './time';

/** Les sujets changés depuis l'envoi. */
export const changedSince = (rd: Rundown, stories: Story[]) => (rd.sentAt ? stories.filter((s) => !s.prep && s.updated > rd.sentAt!) : []);

const clock = (ms: number) => new Date(ms).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', hour12: false });

interface PItem {
  story: string;
  page: string;
  block: string;
  slug: string;
  objId: string;
  kind: string;
  secs: number;
  todo: boolean;
  storySlug: string;
  channel: string;
  channelName: string;
  end: string;
  /** Une vidéo lue sans son son. */
  mute?: boolean;
  playlist: string;
}

interface PTarget {
  key: string;
  name: string;
  mosId: string;
  plugin: boolean;
  icon: string;
  ok: boolean;
  defaultChannel: string;
  items: PItem[];
}

/** Ce que l'envoi ferait partir, calculé par le serveur comme l'envoi lui-même. */
interface Preview {
  room: string;
  stories: number;
  items: number;
  waiting: number;
  targets: PTarget[];
  left: PItem[];
}

/** L'objet en court : sans le plugin devant (`graphics:jt/titre` → `jt/titre`). */
const shortObj = (o: string) => (/^[a-z][a-z0-9_-]*:/.test(o) ? o.slice(o.indexOf(':') + 1) : o);

/** Les lignes d'éléments : la page et le sujet une fois par sujet. */
function Rows({ items, why }: { items: PItem[]; why?: (i: PItem) => string }) {
  return (
    <>
      {items.map((i, n) => {
        const same = n > 0 && items[n - 1].story === i.story;
        const k = elKind(i.objId, i.kind) || i.kind;
        const Icon = EL[k as keyof typeof EL]?.Icon ?? Box;
        const title = i.slug || shortObj(i.objId) || t('Untitled');
        return (
          <div key={i.block} className={`rw${same ? ' same' : ''}`}>
            <span className="p">{same ? '' : i.page}</span>
            <span className="s" title={i.storySlug}>
              {same ? '' : i.storySlug}
            </span>
            <span className={`k k-${k}`}>
              <Icon size={13} />
            </span>
            <span className="t" title={title}>
              {title}
              {i.mute && (
                <span className="mu" title={t('Without sound')}>
                  <VolumeX size={12} />
                </span>
              )}
            </span>
            {why ? (
              <span className="why">{why(i)}</span>
            ) : i.todo ? (
              <span className="st-badge warn">{t('not supplied')}</span>
            ) : (
              <span className="o" title={i.objId}>
                {shortObj(i.objId)}
              </span>
            )}
            <span className="d">{i.secs > 0 ? fmt(i.secs) : ''}</span>
            {i.end && !why ? <span className="e">{i.end}</span> : <span />}
          </div>
        );
      })}
    </>
  );
}

/** Un canal d'une destination : son nom, défaut ou playlists, ses éléments. */
function Chan({ g, name, items }: { g: PTarget; name: string; items: PItem[] }) {
  const [open, setOpen] = useState(true);
  const ch = items[0]?.channel ?? '';
  const gfx = items.some((i) => i.objId.startsWith('graphics:'));
  const lists = new Set(items.filter((i) => i.objId.startsWith('graphics:')).map((i) => i.playlist)).size;
  return (
    <div className={`ch${open ? '' : ' shut'}`}>
      <button type="button" className="chh" onClick={() => setOpen(!open)}>
        <ChevronDown size={13} />
        <b>{name || '—'}</b>
        {!!ch && ch === g.defaultChannel && <span className="tg">{t('default')}</span>}
        {gfx && (
          <span className="tg">
            <List size={11} />
            {lists > 1 ? t('{n} playlists', { n: lists }) : t('{n} playlist', { n: lists })}
          </span>
        )}
        <span className="c">{items.length}</span>
      </button>
      {open && <Rows items={items} />}
    </div>
  );
}

/** Les éléments d'une destination, par canal (dans l'ordre où ils viennent). */
function byChannel(items: PItem[]): [string, PItem[]][] {
  const out = new Map<string, PItem[]>();
  for (const i of items) out.set(i.channel, [...(out.get(i.channel) ?? []), i]);
  return [...out.entries()];
}

function Dest({ g }: { g: PTarget }) {
  const Icon = g.plugin ? pluginIcon(g.icon) : Server;
  const ends = g.items.some((i) => i.end);
  return (
    <section className="dst">
      <div className="dh">
        <Icon size={14} />
        <b>{g.name}</b>
        <small>{g.plugin ? t('Plugin') : 'MOS'}</small>
        <span className="mid">{g.mosId.toUpperCase()}</span>
        <i className={`st-dot ${g.ok ? 'ok' : 'off'}`} />
        <span className="c">{g.items.length}</span>
      </div>
      <div className="cols">
        <span>{t('Page')}</span>
        <span>{t('Story')}</span>
        <span />
        <span>{t('Item')}</span>
        <span>{t('Object')}</span>
        <span className="r">{t('Duration')}</span>
        <span>{ends ? t('End') : ''}</span>
      </div>
      {byChannel(g.items).map(([ch, items]) => (
        <Chan key={ch || '-'} g={g} name={items[0].channelName || ch} items={items} />
      ))}
    </section>
  );
}

/** Pourquoi un élément ne part pas. */
const whyLeft = (i: PItem) => (elKind(i.objId, i.kind) === 'LIVE' || i.kind === 'LIVE' ? t('Live') : i.todo ? t('To supply') : t('No device'));

/** Le récapitulatif avant l'envoi, en lecture seule : par destination et par canal, ce qui part ;
 *  puis ce qui ne part pas. */
function SendModal({ rd, room, onClose }: { rd: Rundown; room: string; onClose: () => void }) {
  const [p, setP] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<Preview>('GET', `/api/rundowns/${rd.id}/send/preview${room ? `?room=${encodeURIComponent(room)}` : ''}`)
      .then(setP)
      .catch((e) => toast((e as Error).message, 'error'));
  }, [rd.id, rd.rev, room]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [onClose]);
  const submit = async () => {
    setBusy(true);
    const r = await send([{ op: 'sendRoom', room: room || undefined }]);
    setBusy(false);
    if (r) onClose();
  };
  // Deux colonnes, chaque section dans la plus courte.
  const cols: React.ReactNode[][] = [[], []];
  const h = [0, 0];
  const put = (node: React.ReactNode, rows: number) => {
    const c = h[0] <= h[1] ? 0 : 1;
    cols[c].push(node);
    h[c] += rows;
  };
  for (const g of p?.targets ?? []) put(<Dest key={g.key} g={g} />, 3 + g.items.length + byChannel(g.items).length);
  if (p?.left.length)
    put(
      <section key="left" className="dst off">
        <div className="dh">
          <Ban size={14} />
          <b>{t('Not sent')}</b>
          <span className="c">{p.left.length}</span>
        </div>
        <Rows items={p.left} why={whyLeft} />
      </section>,
      1 + p.left.length,
    );
  return createPortal(
    <div className="nr-ovl" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="nr-mdl" role="dialog" aria-label={t('Send to {room}', { room })}>
        <div className="nr-mdl-h">
          <SendIcon size={16} />
          <b>{room ? t('Send to {room}', { room }) : t('Send')}</b>
          <div className="sum">
            <span>
              {t('Stories')}
              <b>{p?.stories ?? '–'}</b>
            </span>
            <span>
              {t('Items')}
              <b>{p?.items ?? '–'}</b>
            </span>
            {!!p?.targets.length && <i className="vs" />}
            {p?.targets.map((g) => {
              const Icon = g.plugin ? pluginIcon(g.icon) : Server;
              return (
                <span key={g.key} className="dc" title={g.name}>
                  <Icon size={14} />
                  <b>{g.items.length}</b>
                </span>
              );
            })}
            {!!p?.left.length && (
              <>
                <i className="vs" />
                <span className="dc off" title={t('Not sent')}>
                  <Ban size={14} />
                  <b>{p.left.length}</b>
                </span>
              </>
            )}
          </div>
          <button type="button" className="nr-ib" title={t('Close')} onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="nr-mdl-b">
          <div className="colm">{cols[0]}</div>
          <div className="colm">{cols[1]}</div>
        </div>
        <div className="nr-mdl-f">
          <button type="button" className="st-btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="button" className="st-btn primary" disabled={busy || !p || p.waiting > 0} onClick={() => void submit()}>
            <SendIcon size={14} /> {t('Send')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function RoomModal({ rd, onClose }: { rd: Rundown; onClose: () => void }) {
  const [log, setLog] = useState<Entry[] | null>(null);
  const write = can('newsroom.rundown');
  useEffect(() => {
    api<{ entries: Entry[] }>('GET', `/api/rundowns/${rd.id}/history`)
      .then((r) => setLog(r.entries.filter((e) => e.at >= (rd.sentAt ?? 0))))
      .catch(() => setLog([]));
  }, [rd.id, rd.sentAt, rd.rev]);
  return (
    <Modal
      title={`${t('In the control room')}${rd.room ? ` · ${rd.room}` : ''}`}
      icon={<SendIcon size={16} />}
      wide
      onClose={onClose}
      footer={
        <>
          {write && (
            <button
              type="button"
              className="st-btn danger"
              onClick={() => {
                void send([{ op: 'patchRundown', mos: false }]);
                onClose();
              }}
            >
              {t('Remove from the control room')}
            </button>
          )}
          <span className="st-spacer" />
          <button type="button" className="st-btn" onClick={onClose}>
            {t('Close')}
          </button>
          {write && (
            <button
              type="button"
              className="st-btn primary"
              onClick={async () => {
                if (await send([{ op: 'sendRoom', room: rd.room || undefined }])) toast(t('Sent'));
              }}
            >
              <RefreshCw size={14} /> {t('Send everything again')}
            </button>
          )}
        </>
      }
    >
      <div className="mk-modal-body">
        <div className="mk-sec">
          <span>{t('Changes sent')}</span>
          {(log ?? []).slice(0, 40).map((e) => (
            <div key={e.id} className="mk-log">
              <small>{clock(e.at)}</small>
              {[e.slug, says(e)].filter(Boolean).join(' · ')}
            </div>
          ))}
          {log && !log.length && (
            <div className="mk-log">
              <small>{clock(rd.sentAt ?? 0)}</small>
              {t('Rundown sent')}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** Les sujets pas encore validés : l'envoi est refusé tant qu'il y en a (même règle que le serveur). */
export const unvalidated = (stories: Story[]) => stories.filter((s) => !s.prep && !s.brk && !s.seq && !s.jingle && s.status !== 'ok').length;

/** Le bouton du conducteur : « Envoyer vers <régie> », puis l'heure de l'envoi et les sujets changés. */
export function SendButton({ rd, stories }: { rd: Rundown; stories: Story[] }) {
  const [open, setOpen] = useState(false);
  const rooms = roomNames(useLive((s) => s.settings));
  const room = rd.room || rooms[0] || '';
  const sent = !!(rd.mos && rd.sentAt);
  const n = changedSince(rd, stories).length;
  const waiting = unvalidated(stories);
  if (!sent && !can('newsroom.rundown')) return null;
  if (!sent)
    return (
      <>
        <button type="button" className="nr-snd go" disabled={waiting > 0} title={waiting > 0 ? t('{n} stories not validated', { n: waiting }) : undefined} onClick={() => setOpen(true)}>
          <span>
            {t('Send')}
            {room && <span className="lb"> {t('to {room}', { room })}</span>}
          </span>
          {waiting > 0 && <span className="n">{waiting}</span>}
        </button>
        {open && <SendModal rd={rd} room={room} onClose={() => setOpen(false)} />}
      </>
    );
  return (
    <>
      <button type="button" className="nr-snd" title={`${t('In the control room')}${rd.room ? ` · ${rd.room}` : ''}`} onClick={() => setOpen(true)}>
        {t('Sent')} <small>{clock(rd.sentAt!)}</small>
        {n > 0 && (
          <span className="n" title={t('Changed since sending')}>
            <RefreshCw size={11} /> {n}
          </span>
        )}
      </button>
      {open && <RoomModal rd={rd} onClose={() => setOpen(false)} />}
    </>
  );
}
