// L'envoi en régie : un récapitulatif en lecture seule avant d'envoyer (calculé par le serveur,
// comme l'envoi), puis le journal des changements partis depuis (chaque changement suit tout seul).
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ban, Box, RefreshCw, Send as SendIcon, Server, X } from 'lucide-react';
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
}

interface PTarget {
  key: string;
  name: string;
  mosId: string;
  plugin: boolean;
  icon: string;
  ok: boolean;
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

const Row = ({ i, end }: { i: PItem; end: React.ReactNode }) => (
  <div className="rw">
    <span className="p">{i.page}</span>
    <span className="s">{i.slug || i.objId || t('Untitled')}</span>
    {end}
  </div>
);

/** Le récapitulatif avant l'envoi, en lecture seule : par appareil, ce qui part ; puis ce qui ne part pas. */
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
  // Les plugins un peu plus larges que les appareils et que ce qui ne part pas.
  const widths = [...(p?.targets ?? []).map((g) => (g.plugin ? 1.2 : 0.9)), ...(p?.left.length ? [0.9] : [])];
  const grid = widths.length > 4 ? 'repeat(4, minmax(0, 1fr))' : widths.length ? widths.map((w) => `minmax(0, ${w}fr)`).join(' ') : '1fr';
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
          </div>
          <button type="button" className="nr-ib" title={t('Close')} onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="nr-mdl-b" style={{ gridTemplateColumns: grid }}>
          {p?.targets.map((g) => {
            const Icon = g.plugin ? pluginIcon(g.icon) : Server;
            return (
              <div key={g.key} className="nr-tg2">
                <div className="th2">
                  <Icon size={14} />
                  <span className="nm">{g.name}</span>
                  <small>{g.plugin ? t('Plugin') : 'MOS'}</small>
                  <i className={`st-dot ${g.ok ? 'ok' : 'off'}`} />
                  <span className="c">{g.items.length}</span>
                </div>
                {g.items.map((i) => (
                  <Row key={i.block} i={i} end={i.todo ? <span className="st-badge warn">{t('not supplied')}</span> : <span className="d">{i.secs > 0 ? fmt(i.secs) : ''}</span>} />
                ))}
              </div>
            );
          })}
          {!!p?.left.length && (
            <div className="nr-tg2 off">
              <div className="th2">
                <Ban size={14} />
                <span className="nm">{t('Not sent')}</span>
                <span className="c">{p.left.length}</span>
              </div>
              {p.left.map((i) => {
                const k = elKind(i.objId, i.kind);
                const Icon = EL[k as keyof typeof EL]?.Icon ?? Box;
                return (
                  <Row
                    key={i.block}
                    i={i}
                    end={
                      <span className={`k k-${k}`}>
                        <Icon size={13} />
                      </span>
                    }
                  />
                );
              })}
            </div>
          )}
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
export const unvalidated = (stories: Story[]) => stories.filter((s) => !s.prep && !s.brk && s.status !== 'ok').length;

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
