// Un élément d'un sujet, toujours au même format : la vignette (image, aperçu du Graphics, forme
// d'onde, image du direct ; une place à fournir : son type), puis son titre (modifiable sur place),
// son fichier et d'où il vient, ses réglages (lecteur et fin d'une vidéo, champs d'un Graphics,
// source d'un direct) ; à droite sa durée et son état, puis Modifier et Retirer.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Box, ChevronDown, ExternalLink, File, Film, Pencil, Play, Plus, Trash2, Video, Volume2, VolumeX } from 'lucide-react';
import { openContextMenu, t, toast, type MenuEntry } from '@strata/ui';
import { api } from './api';
import { EL, GraphicTest, editElement, players, usePeaks } from './Elements';
import { VideoEditor } from './Editor';
import { can, pickBlock, send, useLive, type Block, type ElementKind, type MosItem, type Story } from './live';
import { loadSources, mediaUrl, SourceThumb, useSources } from './Media';
import { AIR_ENDS, airAudio, airEnd, channelName, deviceName, editItem, editItemXml, elKind, extractUrl, gfxTiming, graphic, graphicPreview, itemXml, pluginFor, srcOf, SRC_LABEL, useMos, withField } from './mos';
import { itemState } from './parts';
import { pluginIcon } from './Plugins';
import { DurPick } from './Pop';
import { fmt, mosSecs } from './time';

/** L'évènement qui ouvre la fenêtre Retirer d'un élément (son morceau en `detail`). */
export const REMOVE = 'nr-remove-block';

/** Le morceau qui prend la main après un retrait : le suivant, sinon le précédent. */
export const nextBlock = (s: Story, id: string) => {
  const i = s.blocks.findIndex((b) => b.id === id);
  return i < 0 ? null : (s.blocks[i + 1]?.id ?? s.blocks[i - 1]?.id ?? null);
};

/** Le genre d'un élément ; un ancien élément sans genre avec une copie vidéo est une vidéo. */
export const kindOf = (m: MosItem) => elKind(m.objId, m.kind) || (m.proxy ? 'VIDEO' : '');

/** Le fichier d'un élément : la fin de son objet (`livecut:REDON.mxf` → `REDON.mxf`). */
export const fileName = (m: MosItem) => (m.objId.includes(':') ? m.objId.slice(m.objId.indexOf(':') + 1) : m.objId).split('/').pop() || m.objId;

/** Un champ d'une ligne envoyé à la sortie (Entrée ou clic ailleurs) ; Échap l'annule. */
export function Inline({ value, onCommit, placeholder, className, readOnly, title }: { value: string; onCommit: (v: string) => void; placeholder?: string; className?: string; readOnly?: boolean; title?: string }) {
  const [v, setV] = useState<string | null>(null);
  return (
    <input
      className={className}
      value={v ?? value}
      placeholder={placeholder}
      readOnly={readOnly}
      title={title}
      onFocus={() => setV(value)}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setV(value);
          setTimeout(() => (e.target as HTMLInputElement).blur());
        }
      }}
      onBlur={() => {
        if (v !== null && v !== value) onCommit(v);
        setV(null);
      }}
    />
  );
}

/** Une liste à choisir (lecteur, source) : un bouton qui ouvre le menu. */
export function Pick({ value, label, title, options, onPick, disabled }: { value: string; label: string; title: string; options: { value: string; label: string }[]; onPick: (v: string) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      className={`nr-dd${value ? '' : ' empty'}`}
      title={title}
      disabled={disabled}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        openContextMenu(
          { clientX: r.left, clientY: r.bottom + 4 },
          options.map((o) => ({ label: o.label, icon: o.value === value ? <span className="st-dot ok" /> : <span style={{ width: 7 }} />, onClick: () => onPick(o.value) })),
        );
      }}
    >
      <span>{label}</span>
      {!disabled && <ChevronDown size={12} />}
    </button>
  );
}

/** Lue avec son son ou sans. */
export function Snd({ on, onChange, disabled }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" className={`snd-t${on ? ' on' : ''}`} title={on ? t('Sound') : t('Without sound')} disabled={disabled} onClick={() => onChange(!on)}>
      {on ? <Volume2 size={13} /> : <VolumeX size={13} />}
    </button>
  );
}

/** La fin d'une vidéo dans Air : les cinq modes, celui choisi allumé. */
export function Ends({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <span className="nr-ams" title={t('End')}>
      {AIR_ENDS.map((x) => (
        <button key={x} type="button" className={`at m-${x.toLowerCase()}${value === x ? ' on' : ''}`} disabled={disabled} onClick={() => value !== x && onChange(x)}>
          {x}
        </button>
      ))}
    </span>
  );
}

/** Le son d'un élément en 24 barres (sinon son icône). */
function Wave({ url, Icon }: { url: string | null; Icon: typeof Film }) {
  const peaks = usePeaks(url);
  if (!peaks) return <Icon size={20} />;
  const n = 24;
  const step = peaks.length / n;
  const bars = Array.from({ length: n }, (_, i) => Math.max(...peaks.slice(Math.floor(i * step), Math.floor((i + 1) * step)), 0));
  return (
    <span className="wave">
      {bars.map((p, i) => (
        <i key={i} style={{ height: `${Math.max(8, p * 100)}%` }} />
      ))}
    </span>
  );
}

/** Une durée réglée à la fenêtre des minutes et secondes. */
export function DurButton({ value, title, write, onCommit }: { value: number; title: string; write: boolean; onCommit: (v: number) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={ref} type="button" className={`dpk${open ? ' open' : ''}`} title={title} disabled={!write} onClick={() => setOpen(!open)}>
        {value > 0 ? fmt(value) : '—'}
      </button>
      {open && <DurPick anchor={ref.current} value={value} onCommit={onCommit} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Retirer un élément : confirmé, avec sa vignette, son titre, sa durée et son fichier. */
export function RemoveConfirm({ thumb, thumbCls, title, info, extra, onYes, onClose }: { thumb: React.ReactNode; thumbCls: string; title: string; info: string; extra?: React.ReactNode; onYes: () => void; onClose: () => void }) {
  const yes = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    yes.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        onClose();
      }
    };
    addEventListener('keydown', key, true);
    return () => removeEventListener('keydown', key, true);
  }, [onClose]);
  return createPortal(
    <div className="nr-ovl" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="nr-cf" role="dialog" aria-label={t('Remove')}>
        <div className="r">
          <span className={`nr-cfth${thumbCls}`}>{thumb}</span>
          <div>
            <b>{t('Remove “{name}”?', { name: title })}</b>
            {info && <small className="mono">{info}</small>}
          </div>
        </div>
        {extra}
        <div className="f">
          <button type="button" className="st-btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button
            ref={yes}
            type="button"
            className="st-btn danger-solid"
            onClick={() => {
              onClose();
              onYes();
            }}
          >
            {t('Remove')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Le bloc d'un élément (rempli ou à fournir), le même pour tous. */
export function ItemBlock({ s, b, write }: { s: Story; b: Block; write: boolean }) {
  const m = b.mos!;
  const info = useMos((x) => x.info);
  useLive((x) => x.rd?.room);
  const sources = useSources((x) => x.sources);
  const places = info?.places ?? [];
  const direct = !m.mosId && m.kind === 'LIVE' && !!m.source;
  const todo = !m.mosId && !direct;
  const k = (todo || direct ? m.kind || 'VIDEO' : kindOf(m)) as ElementKind | '';
  const E = k ? EL[k] : null;
  const plugin = m.mosId ? pluginFor(b) : undefined;
  const Icon = E?.Icon ?? (plugin ? pluginIcon(plugin.icon) : Box);
  const lost = !!m.mosId && !!info && !info.devices.some((d) => d.mosId === m.mosId);
  const secs = mosSecs(b);
  const canDelete = write && s.blocks.length > 1;
  const g = k === 'CG' && !todo ? graphic(m) : null;
  const timing = k === 'CG' && !todo ? gfxTiming(m) : null;
  const [signal, setSignal] = useState(true);
  const [testing, setTesting] = useState(false);
  const [broken, setBroken] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (k === 'LIVE') loadSources();
  }, [k]);
  // Ce qui le rouvre : la fenêtre de choix (à fournir, direct), sa fenêtre (un élément d'un plugin
  // Strata), ou son plugin HTML5.
  // Une vidéo d'un appareil : la fenêtre de montage, comme dans Air.
  const own = !!k || !!plugin?.app;
  const video = k === 'VIDEO' && !todo && !!m.mosId;
  const edit = write ? (video ? () => setEditing(true) : todo || direct || own ? () => editElement(s.id, b) : plugin ? () => editItem(s.id, b) : undefined) : undefined;
  const remove = () => setAsking(true);
  // Retour arrière ou Suppr sur ce morceau choisi : la même fenêtre.
  useEffect(() => {
    const ask = (e: Event) => (e as CustomEvent<string>).detail === b.id && canDelete && setAsking(true);
    addEventListener(REMOVE, ask);
    return () => removeEventListener(REMOVE, ask);
  }, [b.id, canDelete]);
  // Sans appareil (à fournir, direct) : son titre, sa durée, sa source, son lecteur et sa fin.
  const setEl = (c: { slug?: string; secs?: number; source?: string; channel?: string; end?: string; audio?: boolean }) =>
    void send([{ op: 'setElement', story: s.id, block: b.id, slug: c.slug ?? m.slug, secs: c.secs ?? secs, source: c.source ?? m.source ?? '', channel: c.channel ?? m.channel, end: c.end ?? airEnd(m.metadata), audio: c.audio ?? airAudio(m.metadata) }]);
  // D'un appareil : son `<item>` changé, renvoyé (titre, lecteur, fin, champs, tenue).
  const setItem = (xml: string) => void send([{ op: 'replaceMos', story: s.id, block: b.id, xml, kind: k || undefined }]);
  const setTitle = (v: string) => (m.mosId ? setItem(editItemXml(itemXml(b), { slug: v.trim() })) : setEl({ slug: v.trim() }));
  const reserve = (connector: string) =>
    void api('POST', `/api/rundowns/${s.rundown}/places`, { story: s.id, block: b.id, connector, slug: m.slug || s.slug || t(E?.label ?? 'Video'), secs }).catch((e: Error) => toast(e.message, 'error'));
  const menu = (e: React.MouseEvent) => {
    const text = can('newsroom.write');
    if (!write && !text) return;
    e.preventDefault();
    const items: MenuEntry[] = [];
    if (write) items.push({ label: t('Edit'), icon: <Pencil size={14} />, disabled: !edit, onClick: () => edit?.() });
    if (write && todo && k === 'VIDEO') for (const p of places) items.push({ label: t('Reserve in {name}', { name: p.name }), icon: <Video size={14} />, onClick: () => reserve(p.id) });
    if (text) items.push({ label: t('Text after'), icon: <Plus size={14} />, onClick: () => void send([{ op: 'addBlock', story: s.id, after: b.id }]) });
    if (write) items.push({ label: t('Remove'), icon: <Trash2 size={14} />, danger: true, disabled: !canDelete, onClick: remove });
    openContextMenu(e, items);
  };

  // La vignette.
  let thumb: React.ReactNode;
  let thumbCls = '';
  if (todo) thumb = <Icon size={20} />;
  else if (k === 'CG') {
    const src = g ? graphicPreview(g, 240) : null;
    thumbCls = ' shot';
    thumb = (
      <>
        {src && broken !== src ? <img src={src} alt="" draggable={false} onError={() => setBroken(src)} /> : <Icon size={20} />}
        {src && g && (
          <button type="button" className="pl" title={t('Test')} onClick={() => setTesting(true)}>
            <Play size={10} />
          </button>
        )}
      </>
    );
  } else if (k === 'LIVE' && m.source) {
    thumb = (
      <>
        <SourceThumb source={m.source} onSignal={setSignal} />
        {signal && <span className="sig">LIVE</span>}
      </>
    );
  } else if (k === 'AUDIO') {
    thumbCls = ' aud';
    thumb = <Wave url={mediaUrl(m, m.proxy)} Icon={Icon} />;
  } else {
    const src = mediaUrl(m, m.thumb);
    thumb = src && broken !== src ? <img src={src} alt="" draggable={false} onError={() => setBroken(src)} /> : <Icon size={20} />;
  }

  // D'où il vient.
  let from: React.ReactNode = null;
  if (!todo) {
    const sep = <i>·</i>;
    if (k === 'VIDEO' || k === 'AUDIO') {
      const tb = m.tb || 25;
      const a = (m.edStart ?? 0) / tb;
      const z = m.edDur ? a + m.edDur / tb : m.dur / tb;
      from = (
        <>
          <File size={11} />
          <span className="fn">{fileName(m)}</span>
          {sep}
          {t(SRC_LABEL[srcOf(m.objId)])}
          {z > 0 && (
            <>
              {sep}
              <span className="mono">
                {fmt(a)} → {fmt(z)}
              </span>
            </>
          )}
        </>
      );
    } else if (k === 'CG') {
      from = (
        <>
          <Icon size={11} />
          <span className="fn">{(m.objId.split('/').pop() ?? '').replace(/^graphics:/, '')}</span>
          {sep}
          {['Graphics', channelName(m.channel)].filter(Boolean).join(' ')}
        </>
      );
    } else if (k === 'LIVE') {
      const src = sources.find((x) => x.key === m.source);
      from = (
        <>
          <Icon size={11} />
          <span className="fn">{['Core', src?.kind || m.source].filter(Boolean).join(' · ')}</span>
        </>
      );
    } else
      from = (
        <>
          <Icon size={11} />
          <span className="fn">{m.objId}</span>
          {sep}
          {deviceName(m.mosId)}
        </>
      );
  }

  // Ses réglages.
  let ctl: React.ReactNode = null;
  if (k === 'VIDEO') {
    const chans = players();
    const channel = m.channel || chans[0]?.value || '';
    const end = airEnd(m.metadata) || (todo ? 'NEXT' : 'CUE');
    const set = (c: { channel?: string; end?: string; audio?: boolean }) =>
      todo ? setEl({ channel: c.channel ?? m.channel, end: c.end ?? end, audio: c.audio }) : setItem(editItemXml(itemXml(b), { channel: c.channel ?? channel, end: c.end ?? end, audio: c.audio }));
    ctl = (
      <>
        {chans.length > 0 && <Pick value={channel} label={chans.find((c) => c.value === channel)?.label ?? channelName(channel)} title={t('Player')} options={chans} disabled={!write} onPick={(v) => set({ channel: v })} />}
        <Snd on={airAudio(m.metadata)} disabled={!write} onChange={(v) => set({ audio: v })} />
        <Ends value={end} disabled={!write} onChange={(v) => set({ end: v })} />
      </>
    );
  } else if (k === 'CG' && g) {
    const fields = g.fields.filter((f) => f.kind !== 'image' && f.kind !== 'table' && f.kind !== 'color').slice(0, 2);
    const set = (key: string, value: string) => setItem(itemXml({ ...b, mos: withField(m, key, value) }));
    ctl = fields.map((f) => (
      <label key={f.key}>
        {f.label}
        {f.kind === 'boolean' ? (
          <input type="checkbox" checked={f.value === 'true' || f.value === '1'} disabled={!write} onChange={(e) => set(f.key, e.target.checked ? 'true' : 'false')} />
        ) : (
          <Inline value={f.value} readOnly={!write} onCommit={(v) => set(f.key, v)} />
        )}
      </label>
    ));
  } else if (k === 'LIVE' && !m.mosId) {
    const label = sources.find((x) => x.key === m.source)?.label ?? m.source ?? '';
    ctl = <Pick value={m.source ?? ''} label={label || t('Source')} title={t('Source')} options={sources.map((x) => ({ value: x.key, label: x.label }))} disabled={!write || !sources.length} onPick={(v) => setEl({ source: v, slug: m.slug || sources.find((x) => x.key === v)?.label || '' })} />;
  }

  // Sa durée : prévue (à fournir, direct), tenue (Graphics), sinon celle du fichier.
  let dur: React.ReactNode;
  if (todo || direct) dur = <DurButton value={secs} title={t('Planned duration')} write={write} onCommit={(d) => setEl({ secs: d })} />;
  else if (k === 'CG' && timing) dur = <DurButton value={timing.hold} title={t('Held')} write={write} onCommit={(d) => setItem(editItemXml(itemXml(b), { hold: d }))} />;
  else
    dur = (
      <span className="ro" title={t('Duration')}>
        {secs > 0 ? fmt(secs) : '—'}
      </span>
    );
  let state: React.ReactNode = null;
  if (todo) state = <span className="st-badge warn">{t('To supply')}</span>;
  else if (direct) state = <span className={`st-badge ${signal ? 'ok' : 'warn'}`}>{signal ? t('Signal') : t('No signal')}</span>;
  else if (lost) state = <span className="st-badge">{t('No device')}</span>;
  else if (m.status) {
    const [cls, label] = itemState(m.status);
    state = <span className={`st-badge ${cls}`}>{t(label)}</span>;
  }
  const cut = m.objId.startsWith('livecut:') && m.status.toUpperCase() !== 'READY' ? extractUrl() : null;
  return (
    <div className={`nr-mb${k ? ` k-${k}` : ''}${todo ? ' todo' : ''}`} data-blk={b.id} data-todo={todo ? '1' : undefined} onContextMenu={menu} onDoubleClick={(e) => !(e.target as HTMLElement).closest('input, button') && edit?.()}>
      <span className={`th${thumbCls}`}>
        {thumb}
        {!todo && (
          <span className="k">
            <Icon size={11} />
          </span>
        )}
        {k === 'VIDEO' && !airAudio(m.metadata) && (
          <span className="mut" title={t('Without sound')}>
            <VolumeX size={11} />
          </span>
        )}
      </span>
      <div className="nm">
        <Inline className="lbl" value={m.slug} placeholder={E ? t(E.label) : m.objId} readOnly={!write} onCommit={setTitle} />
        <div className="fl">{from}</div>
        <div className="ctl">{ctl}</div>
      </div>
      <div className="du">
        {dur}
        {state}
      </div>
      <div className="ac">
        {cut && (
          <a className="st-icon-btn ghost" href={cut} target="_blank" rel="noreferrer" title={t('Extract')}>
            <ExternalLink size={13} />
          </a>
        )}
        {edit && (
          <button type="button" className="st-icon-btn ghost" title={t('Edit')} onClick={edit}>
            <Pencil size={13} />
          </button>
        )}
        {canDelete && (
          <button type="button" className="st-icon-btn ghost" title={t('Remove')} onClick={remove}>
            <Trash2 size={13} />
          </button>
        )}
      </div>
      {asking && (
        <RemoveConfirm
          thumb={thumb}
          thumbCls={thumbCls}
          title={m.slug || (E ? t(E.label) : m.objId)}
          info={[secs > 0 ? fmt(secs) : '', todo || direct ? '' : fileName(m)].filter(Boolean).join(' · ')}
          onYes={async () => {
            const next = nextBlock(s, b.id);
            const r = await send([{ op: 'deleteBlock', story: s.id, block: b.id }]);
            if (r && useLive.getState().pick === b.id) pickBlock(next);
          }}
          onClose={() => setAsking(false)}
        />
      )}
      {editing && <VideoEditor s={s} b={b} onClose={() => setEditing(false)} />}
      {testing && g && <GraphicTest title={m.slug || m.objId} g={g} onClose={() => setTesting(false)} />}
    </div>
  );
}
