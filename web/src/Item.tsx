// Un élément d'un sujet, toujours au même format : la vignette (image, aperçu du Graphics, forme
// d'onde, image du direct ; une place à fournir : son type), puis son titre (modifiable sur place),
// son fichier et d'où il vient, ses réglages (lecteur et fin d'une vidéo, champs d'un Graphics,
// source d'un direct) ; à droite sa durée et son état, puis Modifier et Retirer.
import { useEffect, useRef, useState } from 'react';
import { Box, ChevronDown, ExternalLink, File, Film, Pencil, Play, Plus, RotateCcw, Scissors, Trash2, Video, X } from 'lucide-react';
import { openContextMenu, t, toast, type MenuEntry } from '@strata/ui';
import { api } from './api';
import { EL, GraphicTest, clock, editElement, parseClock, players, usePeaks } from './Elements';
import { send, useLive, type Block, type ElementKind, type MosItem, type Story } from './live';
import { loadSources, mediaUrl, SourceThumb, useSources } from './Media';
import { AIR_ENDS, airEnd, channelName, deviceName, editItem, editItemXml, elKind, extractUrl, gfxTiming, graphic, graphicPreview, itemXml, pluginFor, srcOf, SRC_LABEL, useMos, withField } from './mos';
import { itemState } from './parts';
import { pluginIcon } from './Plugins';
import { Pop } from './Pop';
import { fmt, mosSecs, parseDur } from './time';

/** Le genre d'un élément ; un ancien élément sans genre avec une copie vidéo est une vidéo. */
export const kindOf = (m: MosItem) => elKind(m.objId, m.kind) || (m.proxy ? 'VIDEO' : '');

/** Le fichier d'un élément : la fin de son objet (`livecut:REDON.mxf` → `REDON.mxf`). */
const fileName = (m: MosItem) => (m.objId.includes(':') ? m.objId.slice(m.objId.indexOf(':') + 1) : m.objId).split('/').pop() || m.objId;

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
function Pick({ value, label, title, options, onPick, disabled }: { value: string; label: string; title: string; options: { value: string; label: string }[]; onPick: (v: string) => void; disabled?: boolean }) {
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

/** La fin d'une vidéo dans Air. */
function Ends({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <div className="nr-seg sm" title={t('End')}>
      {AIR_ENDS.map((x) => (
        <button key={x} type="button" className={value === x ? 'on' : ''} disabled={disabled} onClick={() => value !== x && onChange(x)}>
          {x}
        </button>
      ))}
    </div>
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

/** Les points d'entrée et de sortie d'une vidéo ou d'un son : la ligne du fichier, ses poignées,
 *  les deux temps, la durée ; « Fichier entier » les efface. */
function TrimPop({ anchor, s, b, onClose }: { anchor: HTMLElement | null; s: Story; b: Block; onClose: () => void }) {
  const m = b.mos!;
  const tb = m.tb || 25;
  const len = m.dur / tb;
  const a0 = (m.edStart ?? 0) / tb;
  const z0 = m.edDur ? ((m.edStart ?? 0) + m.edDur) / tb : len;
  const [inAt, setIn] = useState(a0);
  const [outAt, setOut] = useState(z0);
  useEffect(() => {
    setIn(a0);
    setOut(z0);
  }, [a0, z0]);
  const cur = useRef({ inAt, outAt });
  cur.current = { inAt, outAt };
  const bar = useRef<HTMLDivElement>(null);
  const thumb = mediaUrl(m, m.thumb);
  const commit = (a: number, z: number) => {
    const full = a <= 0.05 && z >= len - 0.05;
    const edStart = full ? 0 : Math.round(a * tb);
    const edDur = full ? 0 : Math.max(1, Math.round((z - a) * tb));
    if (edStart === (m.edStart ?? 0) && edDur === (m.edDur ?? 0)) return;
    void send([{ op: 'trimMos', story: s.id, block: b.id, edStart, edDur }]);
  };
  const at = (x: number) => {
    const r = bar.current!.getBoundingClientRect();
    return Math.min(len, Math.max(0, ((x - r.left) / r.width) * len));
  };
  const drag = (which: 'in' | 'out') => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const move = (ev: PointerEvent) => {
      const v = at(ev.clientX);
      if (which === 'in') setIn(Math.min(v, cur.current.outAt - 0.2));
      else setOut(Math.max(v, cur.current.inAt + 0.2));
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      commit(cur.current.inAt, cur.current.outAt);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  };
  const pct = (x: number) => `${len > 0 ? Math.min(100, Math.max(0, (x / len) * 100)) : 0}%`;
  const field = (v: number, set: (x: number) => void) => (
    <input
      key={v}
      className="mono"
      defaultValue={clock(v)}
      onBlur={(e) => {
        const x = parseClock(e.target.value);
        if (x === null) return void (e.target.value = clock(v));
        set(x);
      }}
      onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), (e.target as HTMLInputElement).blur())}
    />
  );
  return (
    <Pop anchor={anchor} align="right" width={330} onClose={onClose} className="pad">
      <div ref={bar} className="nr-tl2" style={thumb ? { backgroundImage: `url("${thumb}")` } : undefined}>
        <span className="cut" style={{ left: 0, width: pct(inAt) }} />
        <span className="cut" style={{ left: pct(outAt), right: 0 }} />
        <span className="h" style={{ left: pct(inAt) }} title={t('In')} onPointerDown={drag('in')} />
        <span className="h" style={{ left: pct(outAt) }} title={t('Out')} onPointerDown={drag('out')} />
      </div>
      <div className="nr-tlsc mono">
        <span>0:00</span>
        <span>{fmt(len)}</span>
      </div>
      <div className="nr-tlf">
        <label>
          {t('In')}
          {field(inAt, (x) => {
            const v = Math.max(0, Math.min(x, outAt - 0.2));
            setIn(v);
            commit(v, outAt);
          })}
        </label>
        <label>
          {t('Out')}
          {field(outAt, (x) => {
            const v = Math.min(len, Math.max(x, inAt + 0.2));
            setOut(v);
            commit(inAt, v);
          })}
        </label>
        <b className="mono">{fmt(Math.max(0, outAt - inAt))}</b>
        <button
          type="button"
          className="st-icon-btn ghost"
          title={t('Full file')}
          onClick={() => {
            setIn(0);
            setOut(len);
            commit(0, len);
          }}
        >
          <RotateCcw size={14} />
        </button>
      </div>
    </Pop>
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
  const [trim, setTrim] = useState(false);
  const [broken, setBroken] = useState<string | null>(null);
  const trimRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (k === 'LIVE') loadSources();
  }, [k]);
  // Ce qui le rouvre : la fenêtre de choix (à fournir, direct), sa fenêtre (un élément d'un plugin
  // Strata), ou son plugin HTML5.
  const own = !!k || !!plugin?.app;
  const edit = write ? (todo || direct || own ? () => editElement(s.id, b) : plugin ? () => editItem(s.id, b) : undefined) : undefined;
  const remove = () => void send([{ op: 'deleteBlock', story: s.id, block: b.id }]);
  // Sans appareil (à fournir, direct) : son titre, sa durée, sa source, son lecteur et sa fin.
  const setEl = (c: { slug?: string; secs?: number; source?: string; channel?: string; end?: string }) =>
    void send([{ op: 'setElement', story: s.id, block: b.id, slug: c.slug ?? m.slug, secs: c.secs ?? secs, source: c.source ?? m.source ?? '', channel: c.channel ?? m.channel, end: c.end ?? airEnd(m.metadata) }]);
  // D'un appareil : son `<item>` changé, renvoyé (titre, lecteur, fin, champs, tenue).
  const setItem = (xml: string) => void send([{ op: 'replaceMos', story: s.id, block: b.id, xml, kind: k || undefined }]);
  const setTitle = (v: string) => (m.mosId ? setItem(editItemXml(itemXml(b), { slug: v.trim() })) : setEl({ slug: v.trim() }));
  const reserve = (connector: string) =>
    void api('POST', `/api/rundowns/${s.rundown}/places`, { story: s.id, block: b.id, connector, slug: m.slug || s.slug || t(E?.label ?? 'Video'), secs }).catch((e: Error) => toast(e.message, 'error'));
  const menu = (e: React.MouseEvent) => {
    if (!write) return;
    e.preventDefault();
    const items: MenuEntry[] = [{ label: t('Edit'), icon: <Pencil size={14} />, disabled: !edit, onClick: () => edit?.() }];
    if (todo && k === 'VIDEO') for (const p of places) items.push({ label: t('Reserve in {name}', { name: p.name }), icon: <Video size={14} />, onClick: () => reserve(p.id) });
    items.push(
      { label: t('Text after'), icon: <Plus size={14} />, onClick: () => void send([{ op: 'addBlock', story: s.id, after: b.id }]) },
      { label: t('Remove'), icon: <Trash2 size={14} />, danger: true, disabled: !canDelete, onClick: remove },
    );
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
    const set = (c: { channel?: string; end?: string }) =>
      todo ? setEl({ channel: c.channel ?? m.channel, end: c.end ?? end }) : setItem(editItemXml(itemXml(b), { channel: c.channel ?? channel, end: c.end ?? end }));
    ctl = (
      <>
        {chans.length > 0 && <Pick value={channel} label={chans.find((c) => c.value === channel)?.label ?? channelName(channel)} title={t('Player')} options={chans} disabled={!write} onPick={(v) => set({ channel: v })} />}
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
  const durInput = (value: number, title: string, commit: (v: number) => void, empty = '') => (
    <Inline
      className="mono"
      value={value > 0 ? fmt(value) : empty}
      placeholder="—"
      title={title}
      readOnly={!write}
      onCommit={(v) => {
        const d = v.trim() ? parseDur(v) : 0;
        if (d !== null) commit(d);
      }}
    />
  );
  if (todo || direct) dur = durInput(secs, t('Planned duration'), (d) => setEl({ secs: d }));
  else if (k === 'CG' && timing) dur = durInput(timing.hold, t('Held'), (d) => setItem(editItemXml(itemXml(b), { hold: d })));
  else
    dur = (
      <span className="ro" title={t('Duration')}>
        {(k === 'VIDEO' || k === 'AUDIO') && write && m.dur > 0 && (
          <button ref={trimRef} type="button" className={trim ? 'open' : ''} title={`${t('In')} / ${t('Out')}`} onClick={() => setTrim(!trim)}>
            <Scissors size={13} />
          </button>
        )}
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
            <X size={14} />
          </button>
        )}
      </div>
      {trim && <TrimPop anchor={trimRef.current} s={s} b={b} onClose={() => setTrim(false)} />}
      {testing && g && <GraphicTest title={m.slug || m.objId} g={g} onClose={() => setTesting(false)} />}
    </div>
  );
}
