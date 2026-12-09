// L'en-tête du sujet ouvert. À gauche : la page et le type, le titre, l'état, puis l'antenne
// (présentateur, chroniqueurs, invités) et l'équipe (journaliste, JRI, monteur…). À droite, le
// minutage : le réel (lecture + clips), le prévu et sa tenue, l'écart, minuté ou non.
import { useRef, useState } from 'react';
import { ChevronDown, Film, History as HistoryIcon, Lock, LockOpen, Plus, Text, Tv, Users, X, type LucideIcon } from 'lucide-react';
import { Badge, openContextMenu, t } from '@strata/ui';
import { useDirectory, type Contact } from './directory';
import { endEdit, send, startEdit, typeSlug, useLive, type Story, type StoryPatch, type StoryPerson } from './live';
import { Avatar, STATUS_LABEL } from './parts';
import { GuestCall } from './Call';
import { DurPick, PeoplePop, type PersonOpt } from './Pop';
import { mayValidate, useShow } from './shows';
import { abbr, actual, clipSecs, fmt, held, initials, pages, speakSecs } from './time';

/** Les rôles connus, par groupe (un autre rôle se montre tel quel). */
const ROLE_LABEL: Record<string, string> = {
  presenter: 'Presenter',
  columnist: 'Columnist',
  guest: 'Guest',
  journalist: 'Journalist',
  camera: 'Camera operator',
  editor: 'Editing',
  crew: 'Crew member',
};
const AIR_ROLES = ['presenter', 'columnist', 'guest', 'journalist'];
const CREW_ROLES = ['journalist', 'camera', 'editor', 'crew'];

export const roleLabel = (r: string) => (ROLE_LABEL[r] ? t(ROLE_LABEL[r]) : r);

/** Le rôle d'une personne de l'annuaire dans un groupe ; sa fonction pour l'équipe technique. */
function roleOf(c: Contact | undefined, air: boolean): string {
  if (!c) return air ? 'guest' : 'journalist';
  if (c.role === 'crew') return c.title.trim() || 'crew';
  if (air) return c.role;
  return c.role === 'presenter' ? 'journalist' : c.role;
}

/** Les personnes d'un groupe : une par ligne, son rôle (changeable), « + » pour en ajouter. */
function Group({ label, Icon, list, air, write, groups, onChange, extra }: { label: string; Icon: LucideIcon; list: StoryPerson[]; air: boolean; write: boolean; groups: { label: string; list: PersonOpt[] }[]; onChange: (v: StoryPerson[]) => void; extra?: (p: StoryPerson) => React.ReactNode }) {
  const directory = useDirectory((x) => x.people);
  const [open, setOpen] = useState(false);
  const add = useRef<HTMLButtonElement>(null);
  const roles = air ? AIR_ROLES : CREW_ROLES;
  const pick = (name: string) => {
    if (list.some((p) => p.name === name)) return onChange(list.filter((p) => p.name !== name));
    const c = directory.find((x) => x.name === name);
    onChange([...list, { name, role: roleOf(c, air), ...(c ? { contactId: c.id } : {}) }]);
  };
  const roleMenu = (e: React.MouseEvent, p: StoryPerson) => {
    const r = e.currentTarget.getBoundingClientRect();
    const opts = [...roles, ...(roles.includes(p.role) || !p.role ? [] : [p.role])];
    openContextMenu(
      { clientX: r.left, clientY: r.bottom + 4 },
      opts.map((x) => ({
        label: roleLabel(x),
        icon: x === p.role ? <span className="st-dot ok" /> : <span style={{ width: 7 }} />,
        onClick: () => x !== p.role && onChange(list.map((q) => (q.name === p.name ? { ...q, role: x } : q))),
      })),
    );
  };
  return (
    <div className="col">
      <span className="h">
        <Icon size={13} />
        {label}
        {write && (
          <button ref={add} type="button" className={`add${open ? ' open' : ''}`} title={t('Add')} onClick={() => setOpen(!open)}>
            <Plus size={12} />
          </button>
        )}
      </span>
      {list.map((p) => {
        const known = !!p.contactId || directory.some((c) => c.name === p.name);
        return (
          <span key={p.name} className="pr" title={p.name}>
            {known ? (
              <Avatar id={p.name} name={p.name} size={20} />
            ) : (
              <span className="st-avatar fr" style={{ width: 20, height: 20, fontSize: 8.4 }}>
                {initials(p.name)}
              </span>
            )}
            <span>{abbr(p.name)}</span>
            {write ? (
              <button type="button" className="rl" title={t('Role')} onClick={(e) => roleMenu(e, p)}>
                {roleLabel(p.role)}
              </button>
            ) : (
              <small>{roleLabel(p.role)}</small>
            )}
            {extra?.(p)}
            {write && (
              <button type="button" className="x" title={t('Remove')} onClick={() => onChange(list.filter((q) => q.name !== p.name))}>
                <X size={12} />
              </button>
            )}
          </span>
        );
      })}
      {open && <PeoplePop anchor={add.current} groups={groups} picked={list.map((p) => p.name)} free onPick={pick} onClose={() => setOpen(false)} />}
    </div>
  );
}

export function StoryHead({ s, eds, write, onHistory }: { s: Story; eds: [string, string][]; write: boolean; onHistory: () => void }) {
  const settings = useLive((x) => x.settings);
  const stories = useLive((x) => x.stories);
  const rdName = useLive((x) => x.rd?.name ?? '');
  const rdPresenters = useLive((x) => x.rd?.presenters) ?? [];
  const directory = useDirectory((x) => x.people);
  const show = useShow();
  const [dur, setDur] = useState(false);
  const durRef = useRef<HTMLButtonElement>(null);
  const patch = (fields: StoryPatch) => void send([{ op: 'patchStory', id: s.id, fields }]);
  const rate = settings.readRate;
  const speak = speakSecs(s, rate);
  const clips = clipSecs(s);
  const total = actual(s, rate);
  const hold = held(s);
  const over = !hold && s.plan > 0 && total > s.plan + 5;
  const page = s.float || s.prep ? '—' : (pages(stories).get(s.id) ?? '');
  const kinds = settings.kinds.includes(s.kind) || !s.kind ? settings.kinds : [s.kind, ...settings.kinds];
  const kindMenu = (e: React.MouseEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    openContextMenu(
      { clientX: r.left, clientY: r.bottom + 4 },
      kinds.map((k) => ({ label: k, icon: k === s.kind ? <span className="st-dot ok" /> : <span style={{ width: 7 }} />, onClick: () => k !== s.kind && patch({ kind: k }) })),
    );
  };
  const opt = (c: Contact): PersonOpt => ({ name: c.name, note: c.title || undefined });
  const sorted = (order: string[]) => [...directory].sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role) || a.name.localeCompare(b.name)).map(opt);
  const mine = [...new Set([...(show?.presenters ?? []), ...rdPresenters])];
  const airGroups = [
    ...(mine.length ? [{ label: show?.name ?? rdName, list: mine.map((n) => ({ name: n })) }] : []),
    { label: t('Directory'), list: sorted(['presenter', 'guest', 'journalist', 'crew']).filter((p) => !mine.includes(p.name)) },
  ];
  const crewGroups = [{ label: t('Directory'), list: sorted(['journalist', 'crew', 'presenter', 'guest']) }];
  return (
    <div className="nr-hd">
      <div className="lt">
        <div className="row kick">
          <span className="pgn">{page}</span>
          <button type="button" className="tyb" disabled={!write} onClick={kindMenu}>
            {s.kind || t('Type')}
            {write && <ChevronDown size={12} />}
          </button>
          {s.prep && <Badge>{t('Preparation')}</Badge>}
          <span className="sp" />
          {eds.length > 0 && (
            <span className="ed1">
              {eds.map(([id, name]) => (
                <Avatar key={id} id={id} name={name} size={22} />
              ))}
            </span>
          )}
          <button type="button" className="nr-ib" title={t('History')} onClick={onHistory}>
            <HistoryIcon size={15} />
          </button>
        </div>
        <input
          className="ttl"
          value={s.slug}
          placeholder={t('Untitled')}
          readOnly={!write}
          onFocus={() => startEdit(`slug:${s.id}`)}
          onBlur={() => endEdit(`slug:${s.id}`)}
          onChange={(e) => typeSlug(s.id, e.target.value)}
        />
        <div className="row">
          <div className="nr-seg st" title={t('Status')}>
            {(['draft', 'review', 'ok'] as const).map((st) => (
              <button key={st} type="button" className={s.status === st ? 'on' : ''} disabled={!write || (st === 'ok' && s.status !== 'ok' && !mayValidate(show))} onClick={() => s.status !== st && patch({ status: st })}>
                {s.status === st && st !== 'draft' && <i className={`st-dot ${st === 'ok' ? 'ok' : 'warn'}`} />}
                {t(STATUS_LABEL[st])}
              </button>
            ))}
          </div>
        </div>
        <div className="ppl">
          <Group label={t('On-air people')} Icon={Tv} list={s.onAir ?? []} air write={write} groups={airGroups} onChange={(v) => patch({ onAir: v })} extra={(p) => <GuestCall s={s} name={p.name} />} />
          <Group label={t('Team')} Icon={Users} list={s.crew ?? []} air={false} write={write} groups={crewGroups} onChange={(v) => patch({ crew: v })} />
        </div>
      </div>
      <div className="card">
        <div className="top">
          <span className="lb">{t('Est.')}</span>
          <b className={`big${over ? ' over' : ''}`}>{fmt(total)}</b>
          <span className="eq">
            <Text size={12} />
            <span title={t('Read')}>{fmt(speak)}</span>
            <i>+</i>
            <Film size={12} />
            <span title={t('Clips')}>{fmt(clips)}</span>
          </span>
        </div>
        <div className="ln">
          <span className="lb">{t('Planned')}</span>
          <span className={`hold${hold ? ' on' : ''}`}>
            <button ref={durRef} type="button" className={`v${dur ? ' open' : ''}`} title={t('Planned')} disabled={!write} onClick={() => setDur(!dur)}>
              {fmt(s.plan)}
            </button>
            <button type="button" className="l" title={t('Held duration')} disabled={!write || !s.plan} onClick={() => patch({ hold: !hold })}>
              {hold ? <Lock size={12} /> : <LockOpen size={12} />}
              <span>{t('Held')}</span>
            </button>
          </span>
        </div>
        <div className="ln">
          <span className="lb">{t('Over/under')}</span>
          <b className={`num${over ? ' over' : ''}`}>{s.plan > 0 ? fmt(total - s.plan, true) : '—'}</b>
        </div>
        <div className="ln">
          <button type="button" className="swl" disabled={!write} onClick={() => patch({ float: !s.float })}>
            <span className={`sw${s.float ? '' : ' on'}`} />
            {t('In the timing')}
          </button>
        </div>
      </div>
      {dur && <DurPick anchor={durRef.current} value={s.plan} onCommit={(v) => patch({ plan: v })} onClose={() => setDur(false)} />}
    </div>
  );
}

