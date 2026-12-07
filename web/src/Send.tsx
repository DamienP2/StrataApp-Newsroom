// L'envoi en régie : un récapitulatif avant d'envoyer, puis le journal des changements partis
// depuis (chaque changement suit tout seul).
import { useEffect, useState } from 'react';
import { CircleAlert, RefreshCw, Send as SendIcon } from 'lucide-react';
import { Dropdown, Modal, Segmented, locale, t, toast } from '@strata/ui';
import { api } from './api';
import { can, roomNames, send, useLive, type Block, type Rundown, type Story } from './live';
import { elKind, loadMos, useMos } from './mos';
import { says, type Entry } from './History';
import { EL } from './Elements';
import { pluginIcon } from './Plugins';
import { hm, pages } from './time';

/** Les sujets changés depuis l'envoi. */
export const changedSince = (rd: Rundown, stories: Story[]) => (rd.sentAt ? stories.filter((s) => !s.prep && s.updated > rd.sentAt!) : []);

const clock = (ms: number) => new Date(ms).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', hour12: false });

/** Les appareils d'une régie : ses canaux réservés, chez leur connecteur. */
function useDevices(room: string) {
  const rows = useLive((s) => s.settings.rooms ?? []);
  const conns = useMos((s) => s.info?.connectors ?? []);
  return rows
    .filter((r) => r.room === room && r.channel)
    .map((r) => {
      const [cid, ch] = r.channel.split('/');
      const c = conns.find((x) => x.id === cid);
      return { key: r.channel, name: c?.channels.find((x) => x.id === ch)?.name ?? ch ?? r.channel, app: c?.name ?? cid, icon: c?.icon ?? '', ok: !!c?.running };
    });
}

function SendModal({ rd, stories, onClose }: { rd: Rundown; stories: Story[]; onClose: () => void }) {
  const rooms = roomNames(useLive((s) => s.settings));
  const [room, setRoom] = useState(rd.room || rooms[0] || '');
  const [busy, setBusy] = useState(false);
  const devs = useDevices(room);
  useEffect(() => void loadMos(), []);
  const ready = stories.filter((s) => !s.prep && !s.brk);
  const pg = pages(stories.filter((s) => !s.prep));
  const items: [Story, Block][] = ready.flatMap((s) => s.blocks.filter((b) => b.mos).map((b) => [s, b] as [Story, Block]));
  const todo = items.filter(([, b]) => !b.mos!.mosId);
  const waiting = ready.filter((s) => s.status !== 'ok');
  const gfx = useMos((s) => (s.info?.connectors ?? []).some((c) => c.id === 'graphics'));
  const [byPage, setByPage] = useState(!!rd.gfxPages);
  // Le MOS du Core éteint ou injoignable : rien n'arrivera aux plugins de la régie.
  const coreOff = useMos((s) => !!s.info && (!s.info.coreMos || s.info.devices.some((d) => d.core && !d.connected)));
  const submit = async () => {
    if (waiting.length) return;
    setBusy(true);
    const r = await send([{ op: 'sendRoom', room: room || undefined, gfxPages: gfx ? byPage : undefined }]);
    setBusy(false);
    if (r) onClose();
  };
  return (
    <Modal
      title={t('Send to the control room')}
      icon={<SendIcon size={16} />}
      wide
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <button type="button" className="st-btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="submit" className="st-btn primary" disabled={busy || waiting.length > 0}>
            <SendIcon size={14} /> <span className="lb">{t('Send')}</span>
          </button>
        </>
      }
    >
      <div className="mk-modal-body">
        {coreOff && (devs.length > 0 || items.length > 0) && (
          <div className="mk-alert">
            <CircleAlert size={14} /> {t('Core MOS off')}
          </div>
        )}
        <div className="mk-sum">
          <div>
            {t('Stories')}
            <b>{ready.length}</b>
          </div>
          <div>
            {t('Items')}
            <b>{items.length}</b>
          </div>
          <div>
            {t('To supply')}
            <b className={todo.length ? 'warn' : ''}>{todo.length}</b>
          </div>
          <div>
            {t('Not validated')}
            <b className={waiting.length ? 'warn' : ''}>{waiting.length}</b>
          </div>
          <div>
            {t('On air')}
            <b>{hm(rd.start)}</b>
          </div>
        </div>
        {rooms.length > 0 && (
          <div className="nr-set">
            <span>{t('Control room')}</span>
            <div>
              <Dropdown value={room} options={rooms.map((r) => ({ value: r, label: r }))} onChange={setRoom} />
            </div>
          </div>
        )}
        {gfx && (
          <div className="nr-set">
            <span>{t('Graphics playlists')}</span>
            <div>
              <Segmented
                value={byPage ? 'p' : 'o'}
                options={[
                  { value: 'o', label: t('One playlist') },
                  { value: 'p', label: t('One per page') },
                ]}
                onChange={(v) => setByPage(v === 'p')}
              />
            </div>
          </div>
        )}
        {waiting.length > 0 && (
          <div className="mk-sec">
            <span>{t('Not validated')}</span>
            {waiting.map((s) => (
              <div key={s.id} className="mk-todo">
                <CircleAlert size={14} />
                <span>{s.slug || t('Untitled')}</span>
                <small>{pg.get(s.id) ?? ''}</small>
              </div>
            ))}
          </div>
        )}
        {devs.length > 0 && (
          <div className="mk-sec">
            <span>{t('Devices')}</span>
            {devs.map((d) => {
              const Icon = pluginIcon(d.icon);
              return (
                <div key={d.key} className="mk-dev">
                  <Icon size={15} />
                  <span>{d.name}</span>
                  <small>{d.app}</small>
                  <span className={`st-dot ${d.ok ? 'ok' : 'off'}`} />
                </div>
              );
            })}
          </div>
        )}
        {todo.length > 0 && (
          <div className="mk-sec">
            <span>{t('To supply')}</span>
            {todo.map(([s, b]) => {
              const Icon = EL[elKind(b.mos!.objId, b.mos!.kind) as keyof typeof EL]?.Icon ?? SendIcon;
              return (
                <div key={b.id} className="mk-todo">
                  <Icon size={14} />
                  <span>
                    {s.slug || t('Untitled')} · {b.mos!.slug}
                  </span>
                  <small>{pg.get(s.id) ?? ''}</small>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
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

/** Le bouton du conducteur : « Envoyer vers la régie », puis l'heure de l'envoi et les sujets changés. */
export function SendButton({ rd, stories }: { rd: Rundown; stories: Story[] }) {
  const [open, setOpen] = useState(false);
  const sent = !!(rd.mos && rd.sentAt);
  const n = changedSince(rd, stories).length;
  if (!sent && !can('newsroom.rundown')) return null;
  return (
    <>
      <button type="button" className="nr-snd" title={sent ? `${t('In the control room')}${rd.room ? ` · ${rd.room}` : ''}` : t('Send to the control room')} onClick={() => setOpen(true)}>
        {sent ? (
          <>
            {t('Sent')} <small>{clock(rd.sentAt!)}</small>
            {n > 0 && (
              <span className="n" title={t('Changed since sending')}>
                <RefreshCw size={11} /> {n}
              </span>
            )}
          </>
        ) : (
          <>
            <SendIcon size={14} /> <span className="lb">{t('Send')}</span>
          </>
        )}
      </button>
      {open && (sent ? <RoomModal rd={rd} onClose={() => setOpen(false)} /> : <SendModal rd={rd} stories={stories} onClose={() => setOpen(false)} />)}
    </>
  );
}
