// Le sujet ouvert : son titre, son type, son présentateur, ses durées et son état ; puis son texte,
// morceau par morceau (consigne à gauche, texte lu à droite). Un morceau où quelqu'un écrit est en
// lecture seule pour les autres, avec son nom.
import { useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Clock, Eye, EyeOff, FileText, Plus, Trash2, UserRound, Video } from 'lucide-react';
import { Dropdown, Empty, openContextMenu, t, type MenuEntry } from '@strata/ui';
import { can, endEdit, focusBlock, send, startEdit, typeBlock, typeSlug, useLive, type Block, type Person, type Story, type StoryPatch } from './live';
import { Avatar, STATUS_LABEL, StatusBadge } from './parts';
import { actual, fmt, parseDur, readSecs } from './time';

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
function Inline({ value, onCommit, placeholder, className, readOnly, width }: { value: string; onCommit: (v: string) => void; placeholder?: string; className?: string; readOnly?: boolean; width?: number }) {
  const [v, setV] = useState<string | null>(null);
  return (
    <input
      className={className}
      value={v ?? value}
      placeholder={placeholder}
      readOnly={readOnly}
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
    <div className={`nr-blk${locked ? ' locked' : ''}`} onContextMenu={menu}>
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

export function StoryView() {
  const sel = useLive((s) => s.sel);
  const story = useLive((s) => s.stories.find((x) => x.id === s.sel));
  const people = useLive((s) => s.people);
  const me = useLive((s) => s.me);
  const settings = useLive((s) => s.settings);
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
          <button type="button" className="st-btn small nr-status" disabled={!write} onClick={statusMenu}>
            <StatusBadge s={s.status} />
            <ChevronDown size={14} />
          </button>
        </div>
        <div className="nr-meta">
          <Dropdown value={s.kind} placeholder={t('Type')} options={kinds.map((k) => ({ value: k, label: k }))} onChange={(v) => patch({ kind: v })} disabled={!write} className="nr-kind" />
          <span className="nr-chip">
            <UserRound size={12} />
            <Inline value={s.presenter} placeholder={t('Presenter')} readOnly={!write} width={110} onCommit={(v) => patch({ presenter: v })} />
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
          <span className="nr-chip">
            {t('Est.')} <b>{fmt(actual(s, rate))}</b>
          </span>
          <button type="button" className="nr-chip" disabled={!write} onClick={() => patch({ float: !s.float })}>
            {s.float ? <EyeOff size={12} /> : <Eye size={12} />} {s.float ? t('Out of the timing') : t('In the timing')}
          </button>
        </div>
      </div>
      <div className="nr-script">
        {s.blocks.map((b) => (
          <BlockRow key={b.id} s={s} b={b} writer={writerOf(b)} rate={rate} write={write} />
        ))}
        {write && (
          <div className="nr-add">
            <button type="button" className="st-btn small ghost" onClick={() => void send([{ op: 'addBlock', story: s.id }])}>
              <Plus size={13} /> {t('Text')}
            </button>
            <button type="button" className="st-btn small ghost" onClick={() => void send([{ op: 'addBlock', story: s.id, cam: 'CAM 1' }])}>
              <Video size={13} /> {t('Instruction')}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
