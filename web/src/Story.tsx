// Le sujet ouvert : son titre, son type, son présentateur, ses durées et son état ; puis son texte,
// morceau par morceau (consigne à gauche, texte lu à droite). Un morceau où quelqu'un écrit est en
// lecture seule pour les autres, avec son nom.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Clock, Eye, EyeOff, Film, FileText, GripVertical, History as HistoryIcon, Layers, Lock, LockOpen, Pencil, Play, Plus, Scissors, Trash2, UserCheck, UserRound, X } from 'lucide-react';
import { Badge, Dropdown, Empty, openContextMenu, Segmented, t, type MenuEntry } from '@strata/ui';
import { useDirectory, watchDirectory } from './directory';
import { can, endEdit, focusBlock, send, startEdit, typeBlock, typeSlug, useLive, type Block, type Person, type Story, type StoryPatch } from './live';
import { loadSources, mediaUrl, SourceThumb, useSources } from './Media';
import { EL, editElement, GraphicTest, players } from './Elements';
import { AIR_ENDS, airEnd, channelName, editItemXml, deviceName, editItem, elKind, extractUrl, gfxTiming, graphic, graphicPreview, isItem, itemXml, openEl, pluginFor, srcOf, SRC_LABEL, useMos, withField, type Gfx } from './mos';
import { DRAG, pluginIcon, type Drag } from './Panel';
import { Avatar, STATUS_LABEL, StatusBadge, itemState } from './parts';
import { HistoryDialog } from './History';
import { PeoplePick, PersonPick, names } from './pick';
import { mayValidate, useShow } from './shows';
import { actual, clipSecs, fmt, held, mosSecs, parseDur, readSecs, speakSecs } from './time';

/** Un texte qui grandit avec son contenu. */
function Grow({ value, onChange, readOnly, placeholder, onFocus, onBlur }: { value: string; onChange: (v: string) => void; readOnly?: boolean; placeholder?: string; onFocus?: () => void; onBlur?: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      className="nr-txt"
      value={value}
      rows={1}
      readOnly={readOnly}
      spellCheck
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      onFocus={onFocus}
      onBlur={onBlur}
    />
  );
}

/** Un champ d'une ligne envoyé à la sortie (Entrée ou clic ailleurs). */
function Inline({ value, onCommit, placeholder, className, readOnly, width, list }: { value: string; onCommit: (v: string) => void; placeholder?: string; className?: string; readOnly?: boolean; width?: number; list?: string }) {
  const [v, setV] = useState<string | null>(null);
  return (
    <input
      className={className}
      value={v ?? value}
      placeholder={placeholder}
      readOnly={readOnly}
      list={list}
      style={width ? { width } : undefined}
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

function BlockRow({ s, b, writer, rate, write }: { s: Story; b: Block; writer?: Person; rate: number; write: boolean }) {
  const locked = !!writer;
  const menu = (e: React.MouseEvent) => {
    if (!write) return;
    e.preventDefault();
    const items: MenuEntry[] = [
      { label: t('Text after'), icon: <Plus size={14} />, onClick: () => void send([{ op: 'addBlock', story: s.id, after: b.id }]) },
      { label: t('Delete this text'), icon: <Trash2 size={14} />, danger: true, disabled: locked || s.blocks.length < 2, onClick: () => void send([{ op: 'deleteBlock', story: s.id, block: b.id }]) },
    ];
    openContextMenu(e, items);
  };
  return (
    <div className={`nr-blk${locked ? ' locked' : ''}`} data-blk={b.id} onContextMenu={menu}>
      <div className="nr-ins">
        <input
          className="cam"
          value={b.cam}
          placeholder={write ? t('Instruction') : ''}
          readOnly={!write || locked}
          onFocus={() => {
            startEdit(`cam:${b.id}`);
            focusBlock(b.id);
          }}
          onBlur={() => {
            endEdit(`cam:${b.id}`);
            focusBlock(null);
          }}
          onChange={(e) => typeBlock(s.id, b.id, 'cam', e.target.value)}
        />
        <small>{fmt(readSecs(b.text, rate))}</small>
        {writer && (
          <span className="nr-writer">
            <Avatar id={writer.id} name={writer.name} size={16} />
            {writer.name}
          </span>
        )}
      </div>
      <Grow
        value={b.text}
        readOnly={!write || locked}
        placeholder={write ? t('Text read on air') : ''}
        onFocus={() => {
          startEdit(`text:${b.id}`);
          focusBlock(b.id);
        }}
        onBlur={() => {
          endEdit(`text:${b.id}`);
          focusBlock(null);
        }}
        onChange={(v) => typeBlock(s.id, b.id, 'text', v)}
      />
    </div>
  );
}

/** L'état d'un élément dit par son appareil. */
function ItemStatus({ status }: { status: string }) {
  if (!status) return null;
  const [cls, label] = itemState(status);
  return <span className={`st-badge ${cls}`}>{t(label)}</span>;
}

function MosCard({ s, b, write }: { s: Story; b: Block; write: boolean }) {
  if (!b.mos?.mosId) return <ElementCard s={s} b={b} write={write} onEdit={() => editElement(s.id, b)} />;
  return <DeviceCard s={s} b={b} write={write} />;
}

/** Le genre d'un élément ; un ancien élément sans genre avec une copie vidéo est une vidéo. */
const kindOf = (m: NonNullable<Block['mos']>) => elKind(m.objId, m.kind) || (m.proxy ? 'VIDEO' : '');

/** Ce qu'on lit sous le titre d'un élément : d'où il vient, ses points, son lecteur ou sa tenue. */
function itemSub(b: Block, pick = false): string {
  const m = b.mos!;
  const k = kindOf(m);
  if (k === 'CG') {
    const tm = gfxTiming(m);
    const tpl = (m.objId.split('/').pop() ?? '').replace(/^graphics:/, '');
    return [tpl, tm ? (tm.hold > 0 ? `${t('hold')} ${fmt(tm.hold)}` : t('manual out')) : '', channelName(m.channel)].filter(Boolean).join(' · ');
  }
  if (k === 'VIDEO' || k === 'AUDIO') {
    const tb = m.tb || 25;
    const a = (m.edStart ?? 0) / tb;
    const z = m.edDur ? a + m.edDur / tb : m.dur / tb;
    return [t(SRC_LABEL[srcOf(m.objId)]), z > 0 ? `${fmt(a)} → ${fmt(z)}` : '', k === 'VIDEO' && !pick ? channelName(m.channel) : '', k === 'VIDEO' && !pick ? airEnd(m.metadata) : ''].filter(Boolean).join(' · ');
  }
  return [deviceName(m.mosId), m.abstract].filter(Boolean).join(' · ');
}

/** Le lecteur et la fin d'une vidéo, choisis sur sa carte. */
function VideoPick({ m, set }: { m: NonNullable<Block['mos']>; set: (c: { channel: string; end: string }) => void }) {
  useMos((x) => x.info);
  useLive((x) => x.rd?.room);
  const chans = players();
  // Sans lecteur choisi : celui que la régie prendra (le premier).
  const channel = m.channel || chans[0]?.value || '';
  const end = airEnd(m.metadata) || 'CUE';
  return (
    <div className="nr-vpick" onDoubleClick={(e) => e.stopPropagation()}>
      {chans.length > 0 && <Dropdown className="nr-vch" value={channel} placeholder={t('Player')} title={t('Player')} options={chans.map((c) => ({ value: c.value, label: c.label }))} onChange={(v) => set({ channel: v, end })} />}
      <Segmented className="nr-ends" value={end} onChange={(v) => set({ channel, end: v })} options={AIR_ENDS.map((x) => ({ value: x, label: x }))} />
    </div>
  );
}

/** Un élément à fournir : on y glisse le vrai (d'un appareil ou d'un plugin). */
function ElementCard({ s, b, write, onEdit }: { s: Story; b: Block; write: boolean; onEdit: () => void }) {
  const m = b.mos!;
  const E = { id: m.kind ?? 'VIDEO', ...EL[m.kind ?? 'VIDEO'] };
  const secs = mosSecs(b);
  const canDelete = write && s.blocks.length > 1;
  // Un direct lié à une source du Core : son image, et si le signal arrive.
  const live = m.kind === 'LIVE' && !!m.source;
  const sources = useSources((x) => x.sources);
  const [signal, setSignal] = useState(true);
  useEffect(() => {
    if (live) loadSources();
  }, [live]);
  const menu = (e: React.MouseEvent) => {
    if (!write) return;
    e.preventDefault();
    openContextMenu(e, [
      { label: t('Edit'), icon: <Pencil size={14} />, onClick: onEdit },
      { label: t('Text after'), icon: <Plus size={14} />, onClick: () => void send([{ op: 'addBlock', story: s.id, after: b.id }]) },
      { label: t('Remove'), icon: <Trash2 size={14} />, danger: true, disabled: !canDelete, onClick: () => void send([{ op: 'deleteBlock', story: s.id, block: b.id }]) },
    ]);
  };
  return (
    <div className={`nr-mos${live ? '' : ' todo'}${write && m.kind === 'VIDEO' ? ' vid' : ''}`} data-blk={b.id} data-todo={live ? undefined : '1'} onContextMenu={menu} onDoubleClick={() => write && onEdit()}>
      <span className={`nr-thumb k-${E.id}`}>
        {live ? <SourceThumb source={m.source!} onSignal={setSignal} /> : <E.Icon size={16} />}
        {secs > 0 && <small>{fmt(secs)}</small>}
      </span>
      <div>
        <b>{m.slug || t(E.label)}</b>
        <span className="sub">{[live ? (sources.find((x) => x.key === m.source)?.label ?? m.source) : t(E.label), m.kind === 'VIDEO' && !write ? channelName(m.channel) : '', m.kind === 'VIDEO' && !write ? airEnd(m.metadata) : ''].filter(Boolean).join(' · ')}</span>
        {write && m.kind === 'VIDEO' && (
          <VideoPick m={m} set={(c) => void send([{ op: 'setElement', story: s.id, block: b.id, slug: m.slug, secs: Math.round(m.dur / (m.tb || 1)), source: m.source ?? '', channel: c.channel, end: c.end }])} />
        )}
      </div>
      <div className="end">
        {live ? <Badge tone={signal ? undefined : 'warn'}>{signal ? t('Signal') : t('No signal')}</Badge> : <Badge tone="warn">{t('To supply')}</Badge>}
        {write && (
          <button type="button" className="st-icon-btn ghost" title={t('Edit')} onClick={onEdit}>
            <Pencil size={14} />
          </button>
        )}
        {canDelete && (
          <button type="button" className="st-icon-btn ghost" title={t('Remove')} onClick={() => void send([{ op: 'deleteBlock', story: s.id, block: b.id }])}>
            <X size={14} />
          </button>
        )}
      </div>
    </div>
  );
}

/** Un synthé de Graphics : son aperçu (dessiné par Graphics) et ses champs, modifiables ici. */
function GraphicCard({ s, b, g, write, lost, edit, menu, canDelete }: { s: Story; b: Block; g: Gfx; write: boolean; lost: boolean; edit?: () => void; menu: (e: React.MouseEvent) => void; canDelete: boolean }) {
  const m = b.mos!;
  const src = graphicPreview(g, 480);
  const [broken, setBroken] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const secs = mosSecs(b);
  const set = (key: string, value: string) => void send([{ op: 'replaceMos', story: s.id, block: b.id, xml: itemXml({ ...b, mos: withField(m, key, value) }) }]);
  return (
    <div className="nr-mos gfx" data-blk={b.id} onContextMenu={menu}>
      <span className="nr-shot k-CG" onDoubleClick={edit}>
        {src && broken !== src ? <img src={src} alt="" draggable={false} onError={() => setBroken(src)} /> : <Layers size={18} />}
        {secs > 0 && <small>{fmt(secs)}</small>}
      </span>
      <div>
        <b>{m.slug || m.objId}</b>
        <span className="sub">{itemSub(b)}</span>
        <div className="nr-fields">
          {g.fields.map((f) => (
            <label key={f.key}>
              <span>{f.label}</span>
              {f.kind === 'boolean' ? (
                <input type="checkbox" checked={f.value === 'true' || f.value === '1'} disabled={!write} onChange={(e) => set(f.key, e.target.checked ? 'true' : 'false')} />
              ) : f.kind === 'image' || f.kind === 'color' || f.kind === 'table' ? (
                <i>{f.value}</i>
              ) : (
                <Inline value={f.value} readOnly={!write} onCommit={(v) => set(f.key, v)} />
              )}
            </label>
          ))}
        </div>
      </div>
      <div className="end">
        {lost ? <Badge>{t('No device')}</Badge> : <ItemStatus status={m.status} />}
        {src && (
          <button type="button" className="st-icon-btn ghost" title={t('Test')} onClick={() => setTesting(true)}>
            <Play size={14} />
          </button>
        )}
        {edit && (
          <button type="button" className="st-icon-btn ghost" title={t('Edit')} onClick={edit}>
            <Pencil size={14} />
          </button>
        )}
        {canDelete && (
          <button type="button" className="st-icon-btn ghost" title={t('Remove')} onClick={() => void send([{ op: 'deleteBlock', story: s.id, block: b.id }])}>
            <X size={14} />
          </button>
        )}
      </div>
      {testing && <GraphicTest title={m.slug || m.objId} g={g} onClose={() => setTesting(false)} />}
    </div>
  );
}

function DeviceCard({ s, b, write }: { s: Story; b: Block; write: boolean }) {
  const info = useMos((x) => x.info);
  const m = b.mos!;
  const plugin = pluginFor(b);
  const lost = !!info && !info.devices.some((d) => d.mosId === m.mosId);
  const kind = kindOf(m);
  const k0 = kind as keyof typeof EL;
  const Icon = EL[k0]?.Icon ?? (plugin ? pluginIcon(plugin.icon) : Film);
  const secs = mosSecs(b);
  const canDelete = write && s.blocks.length > 1;
  // Un élément d'un plugin Strata (ou dont on connaît le genre) se règle ici ; un autre, dans son
  // plugin HTML5.
  const own = !!kind || !!plugin?.app;
  const edit = write ? (own ? () => editElement(s.id, b) : plugin ? () => editItem(s.id, b) : undefined) : undefined;
  const thumb = mediaUrl(m, m.thumb);
  const [noThumb, setNoThumb] = useState(false);
  const pick = write && kind === 'VIDEO';
  const cut = m.objId.startsWith('livecut:') && m.status.toUpperCase() !== 'READY' ? extractUrl() : null;
  const menu = (e: React.MouseEvent) => {
    if (!write) return;
    e.preventDefault();
    openContextMenu(e, [
      { label: t('Edit'), icon: <Pencil size={14} />, disabled: !edit, onClick: () => edit?.() },
      { label: t('Text after'), icon: <Plus size={14} />, onClick: () => void send([{ op: 'addBlock', story: s.id, after: b.id }]) },
      { label: t('Remove'), icon: <Trash2 size={14} />, danger: true, disabled: !canDelete, onClick: () => void send([{ op: 'deleteBlock', story: s.id, block: b.id }]) },
    ]);
  };
  const g = graphic(m);
  if (g) return <GraphicCard s={s} b={b} g={g} write={write} lost={lost} edit={edit} menu={menu} canDelete={canDelete} />;
  return (
    <div className={`nr-mos${pick ? ' vid' : ''}`} data-blk={b.id} onContextMenu={menu} onDoubleClick={edit}>
      <span className={`nr-thumb${kind ? ` k-${kind}` : ''}`}>
        {thumb && !noThumb ? <img src={thumb} alt="" draggable={false} onError={() => setNoThumb(true)} /> : <Icon size={16} />}
        {secs > 0 && <small>{fmt(secs)}</small>}
      </span>
      <div>
        <b>{m.slug || m.objId}</b>
        <span className="sub">{itemSub(b, pick)}</span>
        {pick && <VideoPick m={m} set={(c) => void send([{ op: 'replaceMos', story: s.id, block: b.id, xml: editItemXml(itemXml(b), c), kind: 'VIDEO' }])} />}
      </div>
      <div className="end">
        {lost ? <Badge>{t('No device')}</Badge> : <ItemStatus status={m.status} />}
        {cut && (
          <a className="st-btn small" href={cut} target="_blank" rel="noreferrer">
            <Scissors size={13} /> {t('Extract')}
          </a>
        )}
        {edit && (
          <button type="button" className="st-icon-btn ghost" title={t('Edit')} onClick={edit}>
            <Pencil size={14} />
          </button>
        )}
        {canDelete && (
          <button type="button" className="st-icon-btn ghost" title={t('Remove')} onClick={() => void send([{ op: 'deleteBlock', story: s.id, block: b.id }])}>
            <X size={14} />
          </button>
        )}
      </div>
    </div>
  );
}

/** Les morceaux du sujet : un texte par ligne, les éléments MOS qui se suivent groupés. */
/** Un morceau du sujet glissé pour le déplacer. */
const BLK = 'application/x-strata-block';

/** Un morceau qu'on déplace par sa poignée (le texte reste sélectionnable). */
function Reorder({ id, write, at, children }: { id: string; write: boolean; at: boolean; children: React.ReactNode }) {
  const [armed, setArmed] = useState(false);
  return (
    <div
      className={`nr-ro${at ? ' at' : ''}`}
      data-ro={id}
      draggable={write && armed}
      onDragStart={(e) => {
        e.dataTransfer.setData(BLK, id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onDragEnd={() => setArmed(false)}
    >
      {write && (
        <span className="nr-grip" title={t('Move')} onPointerDown={() => setArmed(true)} onPointerUp={() => setArmed(false)}>
          <GripVertical size={13} />
        </span>
      )}
      {children}
    </div>
  );
}

function groups(blocks: Block[]): Block[][] {
  const out: Block[][] = [];
  for (const b of blocks) {
    const last = out[out.length - 1];
    if (b.kind === 'mos' && last && last[0].kind === 'mos') last.push(b);
    else out.push([b]);
  }
  return out;
}

export function StoryView() {
  const sel = useLive((s) => s.sel);
  const story = useLive((s) => s.stories.find((x) => x.id === s.sel));
  const people = useLive((s) => s.people);
  const me = useLive((s) => s.me);
  const settings = useLive((s) => s.settings);
  const [drop, setDrop] = useState(false);
  /** Où va le morceau glissé : avant celui-ci (null : à la fin) ; undefined : rien de glissé. */
  const [moveAt, setMoveAt] = useState<string | null | undefined>(undefined);
  useDirectory((x) => x.people);
  const [hist, setHist] = useState(false);
  const show = useShow();
  useEffect(watchDirectory, []);
  if (!sel || !story || story.brk)
    return (
      <section className="nr-story">
        <div className="nr-empty">
          <Empty icon={FileText} text={t('No story open')} />
        </div>
      </section>
    );
  const s = story;
  const write = can('newsroom.write');
  const rate = settings.readRate;
  const here = people.filter((p) => p.story === s.id && p.id !== me?.user.id);
  const eds = [...new Map(here.map((p) => [p.id, p.name])).entries()];
  const writerOf = (b: Block) => here.find((p) => p.block === b.id);
  const patch = (fields: StoryPatch) => void send([{ op: 'patchStory', id: s.id, fields }]);
  const statusMenu = (e: React.MouseEvent) => {
    const items: MenuEntry[] = (['draft', 'review', 'ok'] as const).map((st) => ({
      label: t(STATUS_LABEL[st]),
      icon: s.status === st ? <Check size={14} /> : undefined,
      disabled: st === 'ok' && !mayValidate(show),
      onClick: () => patch({ status: st }),
    }));
    const r = e.currentTarget.getBoundingClientRect();
    openContextMenu({ clientX: r.left, clientY: r.bottom + 4 }, items);
  };
  const speak = speakSecs(s, rate);
  const clips = clipSecs(s);
  const total = actual(s, rate);
  const hold = held(s);
  const kinds = settings.kinds.includes(s.kind) || !s.kind ? settings.kinds : [s.kind, ...settings.kinds];
  return (
    <section className="nr-story">
      <div className="nr-shead">
        <div className="nr-shead-top">
          <input
            className="slug"
            value={s.slug}
            placeholder={t('Untitled')}
            readOnly={!write}
            onFocus={() => startEdit(`slug:${s.id}`)}
            onBlur={() => endEdit(`slug:${s.id}`)}
            onChange={(e) => typeSlug(s.id, e.target.value)}
          />
          {eds.length > 0 && (
            <div className="nr-editing">
              {eds.map(([id, name]) => (
                <Avatar key={id} id={id} name={name} />
              ))}
            </div>
          )}
          {s.prep && <Badge>{t('Preparation')}</Badge>}
          <button type="button" className="st-icon-btn ghost" title={t('History')} onClick={() => setHist(true)}>
            <HistoryIcon size={15} />
          </button>
          <button type="button" className="st-btn small nr-status" disabled={!write} onClick={statusMenu}>
            <StatusBadge s={s.status} />
            <ChevronDown size={14} />
          </button>
        </div>
        <div className="nr-meta">
          <Dropdown value={s.kind} placeholder={t('Type')} options={kinds.map((k) => ({ value: k, label: k }))} onChange={(v) => patch({ kind: v })} disabled={!write} className="nr-kind" />
          <span className="nr-chip nr-pick" title={t('Presenter')}>
            <UserRound size={12} />
            <PersonPick value={s.presenter} prefer="presenter" placeholder={t('Presenter')} disabled={!write} onChange={(v) => patch({ presenter: v })} />
          </span>
          <span className="nr-chip nr-pick nr-assign" title={t('Assigned')}>
            <UserCheck size={12} />
            <PeoplePick list={names(s.assignee)} prefer="journalist" add="Assign" disabled={!write} onChange={(v) => patch({ assignee: v.join(', ') })} />
          </span>
          <span className="nr-chip">
            <Clock size={12} /> {t('Planned')}
            <Inline
              value={fmt(s.plan)}
              readOnly={!write}
              width={44}
              className="mono"
              onCommit={(v) => {
                const d = parseDur(v);
                if (d !== null) patch({ plan: d });
              }}
            />
          </span>
          <button type="button" className={`nr-chip${hold ? ' on' : ''}`} title={t('Held duration')} disabled={!write || !s.plan} onClick={() => patch({ hold: !hold })}>
            {hold ? <Lock size={12} /> : <LockOpen size={12} />} {t('Held')}
          </button>
          <button type="button" className="nr-chip" disabled={!write} onClick={() => patch({ float: !s.float })}>
            {s.float ? <EyeOff size={12} /> : <Eye size={12} />} {s.float ? t('Out of the timing') : t('In the timing')}
          </button>
        </div>
      </div>
      <div
        className={`nr-script${drop ? ' drop' : ''}`}
        onDragEnd={() => setMoveAt(undefined)}
        onDragOver={(e) => {
          if (write && e.dataTransfer.types.includes(BLK)) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            const el = (e.target as HTMLElement).closest('[data-ro]') as HTMLElement | null;
            if (!el) return setMoveAt(null);
            const id = el.dataset.ro!;
            const r = el.getBoundingClientRect();
            const i = s.blocks.findIndex((b) => b.id === id);
            setMoveAt(e.clientY < r.top + r.height / 2 ? id : (s.blocks[i + 1]?.id ?? null));
            return;
          }
          if (!write || !(e.dataTransfer.types.includes(DRAG) || e.dataTransfer.types.includes('text/plain'))) return;
          e.preventDefault();
          setDrop(true);
          // Une place à fournir du même genre que l'objet glissé : elle sera remplie.
          document.querySelectorAll('.nr-mos.over').forEach((x) => x.classList.remove('over'));
          (e.target as HTMLElement).closest('.nr-mos[data-todo]')?.classList.add('over');
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setDrop(false);
            setMoveAt(undefined);
            document.querySelectorAll('.nr-mos.over').forEach((x) => x.classList.remove('over'));
          }
        }}
        onDrop={(e) => {
          const moved = e.dataTransfer.getData(BLK);
          if (moved) {
            e.preventDefault();
            const before = moveAt ?? null;
            setMoveAt(undefined);
            if (write && moved !== before) void send([{ op: 'moveBlock', story: s.id, block: moved, before }]);
            return;
          }
          setDrop(false);
          document.querySelectorAll('.nr-mos.over').forEach((x) => x.classList.remove('over'));
          const el = e.dataTransfer.getData(DRAG);
          if (write && el) {
            e.preventDefault();
            const d = JSON.parse(el) as Drag;
            const target = (e.target as HTMLElement).closest('[data-blk]');
            const at = target?.getAttribute('data-blk') ?? null;
            const ph = target?.hasAttribute('data-todo') ? s.blocks.find((b) => b.id === at && !b.mos?.mosId && b.mos?.kind === d.kind) : undefined;
            if (ph && d.what !== 'ph') openEl({ kind: d.kind, story: s.id, block: ph, obj: d.obj, source: d.source });
            else openEl({ kind: d.kind, story: s.id, after: at, obj: d.obj, source: d.source });
            return;
          }
          const data = e.dataTransfer.getData('text/plain');
          if (!write || !isItem(data)) return;
          e.preventDefault();
          const target = (e.target as HTMLElement).closest('[data-blk]');
          const at = target?.getAttribute('data-blk');
          if (at && target?.hasAttribute('data-todo')) void send([{ op: 'replaceMos', story: s.id, block: at, xml: data }]);
          else void send([{ op: 'addMos', story: s.id, after: at ?? null, xml: data }]);
        }}
      >
        {groups(s.blocks).map((g) =>
          g[0].kind === 'mos' ? (
            <div key={g[0].id} className="nr-blk full">
              <div className="nr-items">
                {g.map((b) => (
                  <Reorder key={b.id} id={b.id} write={write} at={moveAt === b.id}>
                    <MosCard s={s} b={b} write={write} />
                  </Reorder>
                ))}
              </div>
            </div>
          ) : (
            <Reorder key={g[0].id} id={g[0].id} write={write} at={moveAt === g[0].id}>
              <BlockRow s={s} b={g[0]} writer={writerOf(g[0])} rate={rate} write={write} />
            </Reorder>
          ),
        )}
        {write && (
          <div className={`nr-add${moveAt === null ? ' at' : ''}`}>
            <button type="button" className="st-btn small ghost" onClick={() => void send([{ op: 'addBlock', story: s.id }])}>
              <Plus size={13} /> {t('Text')}
            </button>
          </div>
        )}
      </div>
      <div className="nr-sfoot">
        <span>
          {t('Read')} <b>{fmt(speak)}</b>
        </span>
        <span>
          {t('Clips')} <b>{fmt(clips)}</b>
        </span>
        <span>
          {t('Est.')} <b className={!hold && s.plan && total > s.plan + 5 ? 'over' : undefined}>{fmt(total)}</b>
        </span>
        <span>
          {t('Planned')} <b>{fmt(s.plan)}</b>
        </span>
      </div>
      {hist && <HistoryDialog story={s.id} title={s.slug || t('Untitled')} onClose={() => setHist(false)} />}
    </section>
  );
}
