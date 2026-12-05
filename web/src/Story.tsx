// Le sujet ouvert : son titre, son type, son présentateur, ses durées et son état ; puis son texte,
// morceau par morceau (consigne à gauche, texte lu à droite). Un morceau où quelqu'un écrit est en
// lecture seule pour les autres, avec son nom.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Clapperboard, Clock, Eye, EyeOff, Film, FileText, History as HistoryIcon, Layers, Lock, LockOpen, Mic, Pencil, Play, Plus, Radio, Trash2, UserCheck, UserRound, Video, X, type LucideIcon } from 'lucide-react';
import { Badge, Dropdown, Empty, Modal, Segmented, openContextMenu, t, toast, type MenuEntry } from '@strata/ui';
import { caption, useDirectory, watchDirectory } from './directory';
import { can, endEdit, focusBlock, send, startEdit, typeBlock, typeSlug, useLive, type Block, type ElementKind, type Person, type Story, type StoryPatch } from './live';
import { loadSources, mediaUrl, SourceThumb, useSources, VideoModal } from './Media';
import { api } from './api';
import { deviceName, editItem, elKind, graphic, graphicPreview, graphicsOrigin, isItem, itemXml, pluginFor, setTab, useMos, withField, type Gfx } from './mos';
import { pluginIcon } from './Panel';
import { Avatar, STATUS_LABEL, StatusBadge, itemState } from './parts';
import { HistoryDialog } from './History';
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

/** Les éléments à fournir. */
export const ELEMENTS: { id: ElementKind; label: string; Icon: LucideIcon }[] = [
  { id: 'VIDEO', label: 'Video', Icon: Film },
  { id: 'CG', label: 'Lower third', Icon: Layers },
  { id: 'LIVE', label: 'Live', Icon: Radio },
  { id: 'AUDIO', label: 'Sound', Icon: Mic },
];

/** Un élément à fournir : son type, son titre, sa durée (nouveau, ou changé). */
function ElementDialog({ s, kind: kind0, edit, after, onClose }: { s: Story; kind: ElementKind; edit?: Block; after?: string | null; onClose: () => void }) {
  const people = useDirectory((x) => x.people);
  const [kind, setKind] = useState<ElementKind>(edit?.mos?.kind ?? kind0);
  const [slug, setSlug] = useState(edit?.mos?.slug ?? '');
  const [dur, setDur] = useState(edit ? fmt(mosSecs(edit)) : kind0 === 'CG' ? '0:05' : '');
  // Une vidéo : la place se réserve chez un plugin Strata (le montage la remplit) ; un direct :
  // la source du Core qui le porte.
  const places = useMos((x) => x.info?.places) ?? [];
  const [place, setPlace] = useState(edit ? '' : (places[0]?.id ?? ''));
  const sources = useSources((x) => x.sources);
  const [source, setSource] = useState(edit?.mos?.source ?? '');
  useEffect(watchDirectory, []);
  useEffect(loadSources, []);
  const secs = dur.trim() ? parseDur(dur) : 0;
  const reserve = kind === 'VIDEO' && !!place;
  const ok = secs !== null && (!reserve || !!slug.trim());
  const submit = () => {
    if (!ok) return;
    const rd = useLive.getState().rd?.id;
    if (reserve && rd) {
      api('POST', `/api/rundowns/${rd}/places`, { story: s.id, after: after ?? null, block: edit?.id ?? null, connector: place, slug, secs: secs ?? 0 }).catch((e) => toast((e as Error).message, 'error'));
    } else {
      const src = kind === 'LIVE' ? source : '';
      void send([edit ? { op: 'setElement', story: s.id, block: edit.id, slug, secs: secs ?? 0, source: src } : { op: 'addElement', story: s.id, after: after ?? null, kind, slug, secs: secs ?? 0, source: src }]);
    }
    onClose();
  };
  const E = ELEMENTS.find((x) => x.id === kind)!;
  return (
    <Modal
      title={t(E.label)}
      icon={<E.Icon size={16} />}
      wide
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <button type="button" className="st-btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="submit" className="st-btn primary" disabled={!ok}>
            {edit ? t('Save') : t('Add')}
          </button>
        </>
      }
    >
      <div className="nr-form">
        {!edit && (
          <label>
            {t('Type')}
            <Segmented value={kind} options={ELEMENTS.map((x) => ({ value: x.id, label: t(x.label) }))} onChange={(v) => setKind(v as ElementKind)} />
          </label>
        )}
        <label>
          {t('Title')}
          <input autoFocus value={slug} list={kind === 'CG' ? 'nr-captions' : undefined} onChange={(x) => setSlug(x.target.value)} />
        </label>
        <label>
          {t('Duration')}
          <input className="mono" value={dur} placeholder="1:20" onChange={(x) => setDur(x.target.value)} />
        </label>
        {kind === 'VIDEO' && places.length > 0 && (
          <label>
            {t('Reserve at')}
            <Dropdown value={place} options={[{ value: '', label: '—' }, ...places.map((p) => ({ value: p.id, label: p.name }))]} onChange={setPlace} />
          </label>
        )}
        {kind === 'LIVE' && (sources.length > 0 || source) && (
          <label>
            {t('Source')}
            <Dropdown value={source} options={[{ value: '', label: '—' }, ...sources.map((x) => ({ value: x.key, label: x.label })), ...(source && !sources.some((x) => x.key === source) ? [{ value: source, label: source }] : [])]} onChange={setSource} />
          </label>
        )}
      </div>
      <datalist id="nr-captions">
        {people.map((p) => (
          <option key={p.id} value={caption(p)} />
        ))}
      </datalist>
    </Modal>
  );
}

function MosCard({ s, b, write, onEdit }: { s: Story; b: Block; write: boolean; onEdit: (b: Block) => void }) {
  if (!b.mos?.mosId) return <ElementCard s={s} b={b} write={write} onEdit={onEdit} />;
  return <DeviceCard s={s} b={b} write={write} />;
}

/** Un élément à fournir : on y glisse le vrai (d'un appareil ou d'un plugin). */
function ElementCard({ s, b, write, onEdit }: { s: Story; b: Block; write: boolean; onEdit: (b: Block) => void }) {
  const m = b.mos!;
  const E = ELEMENTS.find((x) => x.id === m.kind) ?? ELEMENTS[0];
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
      { label: t('Edit'), icon: <Pencil size={14} />, onClick: () => onEdit(b) },
      { label: t('Text after'), icon: <Plus size={14} />, onClick: () => void send([{ op: 'addBlock', story: s.id, after: b.id }]) },
      { label: t('Remove'), icon: <Trash2 size={14} />, danger: true, disabled: !canDelete, onClick: () => void send([{ op: 'deleteBlock', story: s.id, block: b.id }]) },
    ]);
  };
  return (
    <div className={`nr-mos${live ? '' : ' todo'}`} data-blk={b.id} data-todo={live ? undefined : '1'} onContextMenu={menu} onDoubleClick={() => write && onEdit(b)}>
      <span className={`nr-thumb k-${E.id}`}>
        {live ? <SourceThumb source={m.source!} onSignal={setSignal} /> : <E.Icon size={16} />}
        {secs > 0 && <small>{fmt(secs)}</small>}
      </span>
      <div>
        <b>{m.slug || t(E.label)}</b>
        <span className="sub">{live ? (sources.find((x) => x.key === m.source)?.label ?? m.source) : t(E.label)}</span>
      </div>
      <div className="end">
        {live ? <Badge tone={signal ? undefined : 'warn'}>{signal ? t('Signal') : t('No signal')}</Badge> : <Badge tone="warn">{t('To supply')}</Badge>}
        {write && (
          <button type="button" className="st-icon-btn ghost" title={t('Edit')} onClick={() => onEdit(b)}>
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

/** Le synthé joué en grand par Graphics : son entrée, sa tenue, sa sortie. */
function GraphicTest({ title, g, onClose }: { title: string; g: Gfx; onClose: () => void }) {
  const origin = graphicsOrigin();
  const frame = useRef<HTMLIFrameElement>(null);
  const [phase, setPhase] = useState('');
  const play = (action: 'in' | 'out') => {
    const data = Object.fromEntries(g.fields.map((f) => [f.key, f.value]));
    if (origin) frame.current?.contentWindow?.postMessage({ type: 'pcg-play', projectId: g.project, templateId: g.template, data, action }, origin);
  };
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (ev.source !== frame.current?.contentWindow || ev.origin !== origin) return;
      const m = ev.data as { type?: string; phase?: string } | null;
      if (m?.type === 'pcg-ready') play('in');
      if (m?.type === 'pcg-state') setPhase(m.phase ?? '');
    };
    addEventListener('message', onMessage);
    return () => removeEventListener('message', onMessage);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!origin) return null;
  return (
    <Modal
      title={title}
      icon={<Layers size={16} />}
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className="st-btn" disabled={phase === 'in'} onClick={() => play('in')}>
            {t('Way in')}
          </button>
          <button type="button" className="st-btn" disabled={phase !== 'on'} onClick={() => play('out')}>
            {t('Way out')}
          </button>
          <button type="button" className="st-btn primary" onClick={onClose}>
            {t('Close')}
          </button>
        </>
      }
    >
      <iframe ref={frame} className="nr-gfxtest" src={`${origin}/embed/preview`} title={title} />
    </Modal>
  );
}

function DeviceCard({ s, b, write }: { s: Story; b: Block; write: boolean }) {
  const info = useMos((x) => x.info);
  const m = b.mos!;
  const plugin = pluginFor(b);
  const lost = !!info && !info.devices.some((d) => d.mosId === m.mosId);
  const kind = elKind(m.objId, m.kind);
  const Icon = ELEMENTS.find((x) => x.id === elKind(m.objId, m.kind))?.Icon ?? (plugin ? pluginIcon(plugin.icon) : Film);
  const secs = mosSecs(b);
  const canDelete = write && s.blocks.length > 1;
  const edit = plugin && write ? () => editItem(s.id, b) : undefined;
  // Une vidéo : son image, et sa lecture dans la page (avec ses points d'entrée et de sortie).
  const thumb = mediaUrl(m, m.thumb);
  const [playing, setPlaying] = useState(false);
  const [noThumb, setNoThumb] = useState(false);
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
    <div className="nr-mos" data-blk={b.id} onContextMenu={menu} onDoubleClick={m.proxy ? () => setPlaying(true) : edit}>
      <span className={`nr-thumb${kind ? ` k-${kind}` : ''}`}>
        {thumb && !noThumb ? <img src={thumb} alt="" draggable={false} onError={() => setNoThumb(true)} /> : <Icon size={16} />}
        {secs > 0 && <small>{fmt(secs)}</small>}
      </span>
      <div>
        <b>{m.slug || m.objId}</b>
        <span className="sub">{[deviceName(m.mosId), m.abstract].filter(Boolean).join(' · ')}</span>
      </div>
      <div className="end">
        {lost ? <Badge>{t('No device')}</Badge> : <ItemStatus status={m.status} />}
        {m.proxy && (
          <button type="button" className="st-icon-btn ghost" title={t('Play')} onClick={() => setPlaying(true)}>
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
      {playing && <VideoModal s={s} b={b} write={write} onClose={() => setPlaying(false)} />}
    </div>
  );
}

/** Les morceaux du sujet : un texte par ligne, les éléments MOS qui se suivent groupés. */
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
  const [el, setEl] = useState<{ kind: ElementKind; edit?: Block } | null>(null);
  const info = useMos((x) => x.info);
  const directory = useDirectory((x) => x.people);
  const presenters = directory.filter((p) => p.role === 'presenter');
  const journalists = directory.filter((p) => p.role === 'journalist');
  const [hist, setHist] = useState(false);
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
      disabled: st === 'ok' && !can('newsroom.validate'),
      onClick: () => patch({ status: st }),
    }));
    const r = e.currentTarget.getBoundingClientRect();
    openContextMenu({ clientX: r.left, clientY: r.bottom + 4 }, items);
  };
  /** Les appareils MOS et les plugins (panneau de droite) où prendre un élément. */
  const sources: { id: string; name: string; Icon: LucideIcon }[] = [
    ...(info?.devices ?? []).map((d) => ({ id: `dev:${d.mosId}`, name: d.name, Icon: Film })),
    ...(info?.plugins ?? []).map((p) => ({ id: `plug:${p.id}`, name: p.name, Icon: pluginIcon(p.icon) })),
  ];
  const sourceMenu = (e: React.MouseEvent) => {
    const items: MenuEntry[] = sources.map((x) => ({ label: x.name, icon: <x.Icon size={14} />, onClick: () => setTab(x.id) }));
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
          <span className="nr-chip">
            <UserRound size={12} />
            <Inline value={s.presenter} placeholder={t('Presenter')} readOnly={!write} width={110} list="nr-presenters" onCommit={(v) => patch({ presenter: v })} />
          </span>
          <span className="nr-chip" title={t('Assigned')}>
            <UserCheck size={12} />
            <Inline value={s.assignee ?? ''} placeholder={t('Assigned')} readOnly={!write} width={110} list="nr-journalists" onCommit={(v) => patch({ assignee: v })} />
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
        onDragOver={(e) => {
          if (!write || !e.dataTransfer.types.includes('text/plain')) return;
          e.preventDefault();
          setDrop(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(false);
        }}
        onDrop={(e) => {
          setDrop(false);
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
            <div key={g[0].id} className="nr-blk">
              <div className="nr-ins" />
              <div className="nr-items">
                {g.map((b) => (
                  <MosCard key={b.id} s={s} b={b} write={write} onEdit={(x) => setEl({ kind: x.mos?.kind ?? 'VIDEO', edit: x })} />
                ))}
              </div>
            </div>
          ) : (
            <BlockRow key={g[0].id} s={s} b={g[0]} writer={writerOf(g[0])} rate={rate} write={write} />
          ),
        )}
        {write && (
          <div className="nr-add">
            <button type="button" className="st-btn small ghost" onClick={() => void send([{ op: 'addBlock', story: s.id }])}>
              <Plus size={13} /> {t('Text')}
            </button>
            <button type="button" className="st-btn small ghost k-CAM" onClick={() => void send([{ op: 'addBlock', story: s.id, cam: 'CAM 1' }])}>
              <Video size={13} /> {t('Instruction')}
            </button>
            {ELEMENTS.map((x) => (
              <button key={x.id} type="button" className={`st-btn small ghost k-${x.id}`} onClick={() => setEl({ kind: x.id })}>
                <x.Icon size={13} /> {t(x.label)}
              </button>
            ))}
            {sources.length > 0 && (
              <button type="button" className="st-btn small ghost" title={t('Element')} onClick={sourceMenu}>
                <Clapperboard size={13} /> <ChevronDown size={12} />
              </button>
            )}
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
      {el && <ElementDialog s={s} kind={el.kind} edit={el.edit} onClose={() => setEl(null)} />}
      {hist && <HistoryDialog story={s.id} title={s.slug || t('Untitled')} onClose={() => setHist(false)} />}
      <datalist id="nr-journalists">
        {journalists.map((p) => (
          <option key={p.id} value={p.name} />
        ))}
      </datalist>
      <datalist id="nr-presenters">
        {presenters.map((p) => (
          <option key={p.id} value={p.name} />
        ))}
      </datalist>
    </section>
  );
}
