// Le sujet ouvert : son titre, son type, son présentateur, ses durées et son état ; puis son texte,
// morceau par morceau (consigne à gauche, texte lu à droite). Un morceau où quelqu'un écrit est en
// lecture seule pour les autres, avec son nom.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Clock4, Ellipsis, Eye, EyeOff, FileText, GripVertical, History as HistoryIcon, Lock, LockOpen, Plus, Trash2, UserCheck, UserRound, X } from 'lucide-react';
import { Badge, Dropdown, Empty, openContextMenu, t, type MenuEntry } from '@strata/ui';
import { useDirectory, watchDirectory } from './directory';
import { can, endEdit, focusBlock, send, startEdit, typeBlock, typeSlug, useLive, type Block, type ElementKind, type Person, type Story, type StoryPatch } from './live';
import { EL } from './Elements';
import { Inline, ItemBlock } from './Item';
import { isItem, openPlugin, useMos } from './mos';
import { ownPlugins, pluginIcon } from './Plugins';
import { Avatar, STATUS_LABEL } from './parts';
import { HistoryDialog } from './History';
import { names } from './pick';
import { PeoplePop } from './Pop';
import { mayValidate, useShow } from './shows';
import { actual, clipSecs, fmt, held, parseDur, readSecs, speakSecs } from './time';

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

/** Les places à fournir qu'on ajoute sous le texte. */
const ADD: ElementKind[] = ['VIDEO', 'CG', 'AUDIO', 'LIVE'];

/** Une place à fournir à la fin du sujet, son titre prêt à écrire. */
async function addPlace(story: string, kind: ElementKind) {
  const r = await send([{ op: 'addElement', story, after: null, kind, slug: '', secs: 0 }]);
  const id = r?.created[0];
  if (!id) return;
  // Elle arrive avec le changement : son titre prend la main dès qu'elle est là.
  for (let i = 0; i < 40; i++) {
    const el = document.querySelector<HTMLInputElement>(`[data-blk="${id}"] .lbl`);
    if (el) return el.focus();
    await new Promise((ok) => setTimeout(ok, 25));
  }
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
  const [hist, setHist] = useState(false);
  const [pop, setPop] = useState<null | 'pres' | 'assign'>(null);
  const presRef = useRef<HTMLDivElement>(null);
  const assignRef = useRef<HTMLDivElement>(null);
  const rdName = useLive((x) => x.rd?.name ?? '');
  const rdPresenters = useLive((x) => x.rd?.presenters) ?? [];
  const directory = useDirectory((x) => x.people);
  const show = useShow();
  const plugins = ownPlugins(useMos((x) => x.info?.plugins));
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
  const pluginMenu = (e: React.MouseEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    openContextMenu(
      { clientX: r.left, clientY: r.bottom + 4 },
      plugins.map((p) => {
        const Icon = pluginIcon(p.icon);
        return { label: p.name, icon: <Icon size={14} />, onClick: () => openPlugin(p.id) };
      }),
    );
  };
  const speak = speakSecs(s, rate);
  const clips = clipSecs(s);
  const total = actual(s, rate);
  const hold = held(s);
  const kinds = settings.kinds.includes(s.kind) || !s.kind ? settings.kinds : [s.kind, ...settings.kinds];
  const assigned = names(s.assignee);
  // Le présentateur : un de ceux du conducteur (sans eux, ceux de l'annuaire).
  const presGroups = rdPresenters.length
    ? [{ label: show?.name ?? rdName, list: [...new Set([...rdPresenters, ...(s.presenter ? [s.presenter] : [])])].map((n) => ({ name: n })) }]
    : [{ label: t('Directory'), list: directory.filter((p) => p.role === 'presenter').map((p) => ({ name: p.name, note: p.title || undefined })) }];
  const assignList = [...directory]
    .sort((a, b) => Number(b.role === 'journalist') - Number(a.role === 'journalist') || a.name.localeCompare(b.name))
    .map((p) => ({ name: p.name, note: p.title || undefined }));
  return (
    <section className="nr-story">
      <div className="nr-sh">
        <div className="r top">
          <input
            className="slug"
            value={s.slug}
            placeholder={t('Untitled')}
            readOnly={!write}
            onFocus={() => startEdit(`slug:${s.id}`)}
            onBlur={() => endEdit(`slug:${s.id}`)}
            onChange={(e) => typeSlug(s.id, e.target.value)}
          />
          <div className="nr-seg st" title={t('Status')}>
            {(['draft', 'review', 'ok'] as const).map((st) => (
              <button key={st} type="button" className={s.status === st ? 'on' : ''} disabled={!write || (st === 'ok' && s.status !== 'ok' && !mayValidate(show))} onClick={() => s.status !== st && patch({ status: st })}>
                {s.status === st && st !== 'draft' && <i className={`st-dot ${st === 'ok' ? 'ok' : 'warn'}`} />}
                {t(STATUS_LABEL[st])}
              </button>
            ))}
          </div>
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
        </div>
        <div className="r">
          <Dropdown value={s.kind} placeholder={t('Type')} options={kinds.map((k) => ({ value: k, label: k }))} onChange={(v) => patch({ kind: v })} disabled={!write} className="nr-kind" />
          <div ref={presRef} className={`nr-grp${pop === 'pres' ? ' open' : ''}`} title={t('Presenter')}>
            <UserRound size={13} />
            {s.presenter && (
              <span className="nr-pp">
                <Avatar id={s.presenter} name={s.presenter} size={20} />
                <span className={write ? 'go' : undefined} onClick={() => write && setPop(pop === 'pres' ? null : 'pres')}>
                  {s.presenter}
                </span>
                {write && (
                  <button type="button" className="x" title={t('Remove')} onClick={() => patch({ presenter: '' })}>
                    <X size={12} />
                  </button>
                )}
              </span>
            )}
            {write && !s.presenter && (
              <button type="button" className="add" title={t('Add')} onClick={() => setPop(pop === 'pres' ? null : 'pres')}>
                <Plus size={13} />
              </button>
            )}
          </div>
          <div ref={assignRef} className={`nr-grp${pop === 'assign' ? ' open' : ''}`} title={t('Assigned')}>
            <UserCheck size={13} />
            {assigned.map((n) => (
              <span key={n} className="nr-pp">
                <Avatar id={n} name={n} size={20} />
                <span>{n}</span>
                {write && (
                  <button type="button" className="x" title={t('Remove')} onClick={() => patch({ assignee: assigned.filter((x) => x !== n).join(', ') })}>
                    <X size={12} />
                  </button>
                )}
              </span>
            ))}
            {write && (
              <button type="button" className="add" title={t('Assign')} onClick={() => setPop(pop === 'assign' ? null : 'assign')}>
                <Plus size={13} />
              </button>
            )}
          </div>
        </div>
        <div className="r">
          <label className="nr-dur">
            <Clock4 size={13} /> {t('Planned')}
            <Inline
              value={fmt(s.plan)}
              readOnly={!write}
              className="mono"
              onCommit={(v) => {
                const d = parseDur(v);
                if (d !== null) patch({ plan: d });
              }}
            />
          </label>
          <button type="button" className={`nr-tg${hold ? ' on' : ''}`} title={t('Held duration')} disabled={!write || !s.plan} onClick={() => patch({ hold: !hold })}>
            {hold ? <Lock size={13} /> : <LockOpen size={13} />} {t('Held')}
          </button>
          <button type="button" className={`nr-tg${s.float ? '' : ' on'}`} title={s.float ? t('Out of the timing') : t('In the timing')} disabled={!write} onClick={() => patch({ float: !s.float })}>
            {s.float ? <EyeOff size={13} /> : <Eye size={13} />} {t('In the timing')}
          </button>
          <div className="nr-stats">
            <span>
              {t('Read')}
              <b>{fmt(speak)}</b>
            </span>
            <span>
              {t('Clips')}
              <b>{fmt(clips)}</b>
            </span>
            <span>
              {t('Est.')}
              <b className={!hold && s.plan && total > s.plan + 5 ? 'over' : undefined}>{fmt(total)}</b>
            </span>
          </div>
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
          if (!write || !e.dataTransfer.types.includes('text/plain')) return;
          e.preventDefault();
          setDrop(true);
          // Une place à fournir : elle sera remplie.
          document.querySelectorAll('.nr-mb.over').forEach((x) => x.classList.remove('over'));
          (e.target as HTMLElement).closest('.nr-mb[data-todo]')?.classList.add('over');
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setDrop(false);
            setMoveAt(undefined);
            document.querySelectorAll('.nr-mb.over').forEach((x) => x.classList.remove('over'));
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
          document.querySelectorAll('.nr-mb.over').forEach((x) => x.classList.remove('over'));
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
                    <ItemBlock s={s} b={b} write={write} />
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
            {ADD.map((k) => {
              const E = EL[k];
              return (
                <button key={k} type="button" className={`st-btn small ghost k-${k}`} onClick={() => void addPlace(s.id, k)}>
                  <E.Icon size={13} /> {t(E.label)}
                </button>
              );
            })}
            <button type="button" className="st-icon-btn ghost" title={t('Plugins')} disabled={!plugins.length} onClick={pluginMenu}>
              <Ellipsis size={15} />
            </button>
          </div>
        )}
      </div>
      {hist && <HistoryDialog story={s.id} title={s.slug || t('Untitled')} onClose={() => setHist(false)} />}
      {pop === 'pres' && (
        <PeoplePop
          anchor={presRef.current}
          groups={presGroups}
          picked={s.presenter ? [s.presenter] : []}
          free={!rdPresenters.length}
          onPick={(n) => {
            patch({ presenter: n === s.presenter ? '' : n });
            setPop(null);
          }}
          onClose={() => setPop(null)}
        />
      )}
      {pop === 'assign' && (
        <PeoplePop
          anchor={assignRef.current}
          groups={[{ label: t('Directory'), list: assignList }]}
          picked={assigned}
          free
          onPick={(n) => patch({ assignee: (assigned.includes(n) ? assigned.filter((x) => x !== n) : [...assigned, n]).join(', ') })}
          onClose={() => setPop(null)}
        />
      )}
    </section>
  );
}
