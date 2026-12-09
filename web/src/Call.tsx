// Les invités Call d'un sujet : la fenêtre « Invité Call » (nom, e-mail, type, canal, format,
// heures de l'e-mail, de l'ouverture et de la fermeture du lien), l'élément dans le sujet (comme
// les autres : vignette, titre, « Call · Direct · Canal 2 · 16:9 », heures, durée, état en
// direct), l'icône des invités à l'antenne et la pastille du conducteur. Les heures prises d'un
// préréglage suivent le sujet quand il bouge.
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Pencil, Phone, Trash2, X } from 'lucide-react';
import { confirmDialog, openContextMenu, t, toast, type MenuEntry } from '@strata/ui';
import { ApiError } from './api';
import { CLOSES, DEFAULT_PRESETS, OPENS, SEND, airOf, callAction, callBlocks, callCfg, describe, dhmOf, hmOf, inviteId, parseDhm, saveCall, shortOf, stateOf, timesOf, useCall, useCallAllowed, type Invite, type Presets } from './call';
import { create } from 'zustand';
import { useDirectory, watchDirectory } from './directory';
import { DurButton, Inline, REMOVE, RemoveConfirm, nextBlock } from './Item';
import { can, pickBlock, send, useLive, type Block, type Story } from './live';
import { editItemXml, itemXml } from './mos';
import { useServerNow } from './parts';
import { serverNow } from './servertime';
import { fmt, mosSecs } from './time';

// ---------- La fenêtre ----------

interface Open {
  story: string;
  /** L'élément rouvert ; sans lui, un nouveau, après `after`. */
  block?: string;
  after?: string | null;
}

const useOpen = create<{ open: Open | null }>(() => ({ open: null }));
export const openCall = (o: Open | null) => useOpen.setState({ open: o });

/** Les messages de Call (le champ refusé) en clair. */
function why(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  const f = /^call: (\w+)/.exec(m)?.[1];
  if (f === 'name') return t('A name is needed');
  if (f === 'email') return t('Invalid e-mail');
  if (f === 'opens' || f === 'closes' || f === 'send') return t('Check the times');
  if (e instanceof ApiError && e.status === 502) return t('Call does not answer');
  return m;
}

function Seg<T extends string | number>({ value, options, onChange, disabled }: { value: T; options: { v: T; label: string }[]; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <div className={`sg${disabled ? ' off' : ''}`}>
      {options.map((o) => (
        <button key={String(o.v)} type="button" className={o.v === value ? 'on' : ''} disabled={disabled} onClick={() => onChange(o.v)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Une heure saisie (« 7/12 18:31 ») : gardée en sortant du champ. */
function TimeIn({ value, onCommit, ref0 }: { value: number | null; onCommit: (v: number) => void; ref0: number }) {
  const [v, setV] = useState<string | null>(null);
  const shown = value === null ? '' : dhmOf(value);
  return (
    <input
      className="mono"
      value={v ?? shown}
      placeholder="—"
      onFocus={() => setV(shown)}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          e.stopPropagation();
          setV(shown);
          setTimeout(() => (e.target as HTMLInputElement).blur());
        }
      }}
      onBlur={() => {
        const t1 = v !== null && v !== shown ? parseDhm(v, value ?? ref0) : null;
        if (t1 !== null) onCommit(t1);
        setV(null);
      }}
    />
  );
}

function CallModal({ o }: { o: Open }) {
  const s = useLive((x) => x.stories.find((y) => y.id === o.story));
  const b = o.block ? s?.blocks.find((x) => x.id === o.block) : undefined;
  const cfg = useMemo(() => (b?.mos ? callCfg(b.mos) : null), [b?.mos]);
  const inv = useCall((x) => (cfg ? x.invites[cfg.id] : undefined));
  const directory = useDirectory((x) => x.people);
  useEffect(watchDirectory, []);
  const now = useServerNow(15_000);
  // L'heure d'antenne suit le sujet (déplacé, minutage changé) pendant que la fenêtre est ouverte.
  useLive((x) => x.stories);
  useLive((x) => x.rd);
  const air = airOf(o.story);
  const [name, setName] = useState(cfg?.name ?? '');
  const [role, setRole] = useState(cfg?.role ?? '');
  const [email, setEmail] = useState(cfg?.email ?? '');
  const [kind, setKind] = useState<'direct' | 'off'>(cfg?.kind ?? 'direct');
  const [target, setTarget] = useState(cfg?.target ?? 0);
  const [fmt0, setFmt] = useState<'16:9' | '9:16'>(cfg?.fmt ?? '16:9');
  const [pr, setPr] = useState<Presets>(cfg ? cfg.presets : DEFAULT_PRESETS);
  const [fixed, setFixed] = useState({ send: inv?.sendAt ?? cfg?.send ?? null, opens: inv?.opens ?? cfg?.opens ?? null, closes: inv?.closes ?? cfg?.closes ?? null });
  const [busy, setBusy] = useState(false);
  const times = timesOf(pr, air, now, fixed);
  const state = inv?.state;
  const [stLabel, stCls] = stateOf(state);
  const close = () => openCall(null);
  const known = !!cfg && !!inv && state !== 'revoked';
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        close();
      }
    };
    addEventListener('keydown', key, true);
    return () => removeEventListener('keydown', key, true);
  }, []);
  const pickName = (v: string) => {
    setName(v);
    const c = directory.find((x) => x.name === v.trim());
    if (c) {
      if (c.email && !email.trim()) setEmail(c.email);
      if (c.title) setRole(c.title);
    }
  };
  /** Une heure saisie : elle n'en suit plus aucune autre. */
  const fix = (k: keyof Presets, v: number) => {
    const cur = timesOf(pr, air, now, fixed);
    setFixed({ ...cur, [k]: v });
    // Une ouverture « à l'envoi » garde l'heure de l'envoi saisie.
    setPr({ ...pr, [k]: '' });
  };
  const choose = (k: keyof Presets, v: string) => {
    setFixed(timesOf(pr, air, now, fixed));
    setPr({ ...pr, [k]: v });
  };
  const save = async () => {
    if (busy) return;
    if (!name.trim()) return toast(t('A name is needed'), 'error');
    const { send: sAt, opens, closes } = times;
    if (opens === null || closes === null || (pr.send && sAt === null)) return toast(t('No on-air time'), 'error');
    if (closes <= opens || closes <= now) return toast(t('Check the times'), 'error');
    setBusy(true);
    try {
      const r = await saveCall({
        story: o.story,
        block: o.block,
        after: o.after,
        name: name.trim(),
        role: role.trim(),
        email: email.trim(),
        kind,
        target: kind === 'off' ? 0 : target,
        fmt: fmt0,
        air,
        send: !email.trim() ? 'none' : pr.send === 'now' ? 'now' : sAt,
        opens: pr.opens === 'mail' && pr.send === 'now' ? 'now' : opens,
        closes,
        presets: pr,
        ...(o.block ? {} : { secs: 0 }),
      });
      if (r.created?.[0] && !o.block) pickBlock(r.created[0]);
      close();
    } catch (e) {
      toast(why(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const act = async (what: 'send' | 'revoke') => {
    if (!o.block) return;
    if (what === 'revoke' && !(await confirmDialog({ title: t('Revoke the invitation?'), confirm: t('Revoke'), danger: true }))) return;
    try {
      await callAction(o.block, what);
      if (what === 'send') toast(t('Sent'), 'info');
    } catch (e) {
      toast(why(e), 'error');
    }
  };
  const row = (k: keyof Presets, label: string, list: { v: string; label: string }[], value: number | null, ok: (v: string) => boolean) => (
    <>
      <span className="k2">{label}</span>
      <div className="pre">
        {list.map((x) => (
          <button key={x.v} type="button" className={pr[k] === x.v ? 'on' : ''} disabled={!ok(x.v)} onClick={() => choose(k, x.v)}>
            {t(x.label)}
          </button>
        ))}
      </div>
      <TimeIn value={value} ref0={air ?? now} onCommit={(v) => fix(k, v)} />
    </>
  );
  const relative = (v: string) => air !== null || v === 'now' || v === 'mail' || v === 'eod' || /^\d+$/.test(v);
  return createPortal(
    <div className="nr-ovl nr-cmv" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <form
        className="nr-cm"
        role="dialog"
        aria-label={t('Call guest')}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <header>
          <Phone size={16} className="ic" />
          <h3>{t('Call guest')}</h3>
          {stLabel && <span className={`st-badge ${stCls}`}>{t(stLabel)}</span>}
          <button type="button" className="x" title={t('Close')} onClick={close}>
            <X size={16} />
          </button>
        </header>
        <div className="bd">
          <div className="r2">
            <label className="f">
              <span>{t('Name')}</span>
              <input autoFocus value={name} list="nr-cm-names" onChange={(e) => pickName(e.target.value)} />
              <datalist id="nr-cm-names">
                {directory.map((c) => (
                  <option key={c.id} value={c.name}>
                    {c.title}
                  </option>
                ))}
              </datalist>
            </label>
            <label className="f">
              <span>{t('E-mail')}</span>
              <input type="email" value={email} list="nr-cm-mails" onChange={(e) => setEmail(e.target.value)} />
              <datalist id="nr-cm-mails">
                {directory
                  .filter((c) => c.email)
                  .map((c) => (
                    <option key={c.id} value={c.email}>
                      {c.name}
                    </option>
                  ))}
              </datalist>
            </label>
          </div>
          <div className="r3">
            <div className="f">
              <span>{t('Type')}</span>
              <Seg value={kind} options={[{ v: 'direct', label: t('Live') }, { v: 'off', label: 'Off' }]} onChange={setKind} />
            </div>
            <div className="f">
              <span>{t('Channel')}</span>
              <Seg value={kind === 'off' ? -1 : target} disabled={kind === 'off'} options={[{ v: 0, label: t('Waiting') }, ...[1, 2, 3, 4].map((n) => ({ v: n, label: String(n) }))]} onChange={setTarget} />
            </div>
            <div className="f">
              <span>{t('Format')}</span>
              <Seg value={fmt0} options={[{ v: '16:9', label: '16:9' }, { v: '9:16', label: '9:16' }]} onChange={setFmt} />
            </div>
          </div>
          <div className="f">
            <span className="hh">
              {t('Times')}
              <span className="air">
                {t('Air time')} <b>{air === null ? '—' : hmOf(air)}</b>
              </span>
            </span>
            <div className="hrs">
              {row('send', t('Mail'), SEND, inv?.mailed && email.trim() === inv.email ? inv.mailed : times.send, (v) => relative(v) && (air !== null || v === 'now'))}
              {row('opens', t('Opens'), OPENS, times.opens, (v) => air !== null || v === 'mail')}
              {row('closes', t('Closes'), CLOSES, times.closes, (v) => air !== null || times.opens !== null || v === 'eod')}
            </div>
          </div>
        </div>
        <footer>
          {known && (
            <>
              <button type="button" className="st-btn small ghost" disabled={!email.trim()} onClick={() => void act('send')}>
                {t('Resend')}
              </button>
              <button type="button" className="st-btn small ghost red" onClick={() => void act('revoke')}>
                {t('Revoke')}
              </button>
            </>
          )}
          <span className="sp" />
          <button type="button" className="st-btn" onClick={close}>
            {t('Cancel')}
          </button>
          <button type="submit" className="st-btn primary" disabled={busy || !name.trim()}>
            {t('Save')}
          </button>
        </footer>
      </form>
    </div>,
    document.body,
  );
}

/** La fenêtre ouverte (une seule à la fois). */
export function CallHost() {
  const o = useOpen((x) => x.open);
  return o ? <CallModal key={`${o.story}/${o.block ?? ''}`} o={o} /> : null;
}

// ---------- L'élément dans le sujet ----------

/** La vignette d'un invité (Call ne donne pas encore son image aux plugins). */
export function GuestThumb() {
  return (
    <svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" className="who" aria-hidden="true">
      <path d="M48 90c2-20 15-28 32-28s30 8 32 28Z" fill="#4a5a4a" />
      <ellipse cx="80" cy="44" rx="15" ry="18" fill="#d8b090" />
      <path d="M64 42c0-14 7-21 16-21s17 7 16 21c-3-7-8-10-16-10s-13 3-16 10Z" fill="#8a8a8a" />
    </svg>
  );
}

const useInvite = (b: Block): Invite | undefined => useCall((x) => (b.mos ? x.invites[inviteId(b.mos)] : undefined));

export function CallBlock({ s, b, write }: { s: Story; b: Block; write: boolean }) {
  const m = b.mos!;
  const cfg = callCfg(m);
  const inv = useInvite(b);
  const allowed = useCallAllowed();
  const [asking, setAsking] = useState(false);
  const [revoke, setRevoke] = useState(true);
  const secs = mosSecs(b);
  const canDelete = write && s.blocks.length > 1;
  const edit = write && allowed ? () => openCall({ story: s.id, block: b.id }) : undefined;
  useEffect(() => {
    const ask = (e: Event) => (e as CustomEvent<string>).detail === b.id && canDelete && setAsking(true);
    addEventListener(REMOVE, ask);
    return () => removeEventListener(REMOVE, ask);
  }, [b.id, canDelete]);
  const setItem = (xml: string) => void send([{ op: 'replaceMos', story: s.id, block: b.id, xml }]);
  const kind = inv?.kind ?? cfg.kind;
  const target = inv ? inv.target : cfg.target;
  const parts = describe(kind, target, inv?.fmt ?? cfg.fmt);
  const air = inv?.air ?? cfg.air;
  const mail = inv ? (inv.mailed ?? inv.sendAt) : cfg.send;
  const times: [string, number | null][] = [
    ['Mail', mail],
    ['Opens', inv?.opens ?? cfg.opens],
    ['Closes', inv?.closes ?? cfg.closes],
  ];
  const [label, cls] = stateOf(inv?.state);
  const live = !!inv && (inv.state === 'connected' || inv.state === 'ready');
  const menu = (e: React.MouseEvent) => {
    if (!write) return;
    e.preventDefault();
    const items: MenuEntry[] = [
      { label: t('Edit'), icon: <Pencil size={14} />, disabled: !edit, onClick: () => edit?.() },
      { label: t('Remove'), icon: <Trash2 size={14} />, danger: true, disabled: !canDelete, onClick: () => setAsking(true) },
    ];
    openContextMenu(e, items);
  };
  const thumb = (
    <>
      <GuestThumb />
      <span className="k">
        <Phone size={11} />
      </span>
    </>
  );
  const open = !!inv && inv.state !== 'revoked' && inv.state !== 'expired';
  return (
    <div className="nr-mb k-CALL" data-blk={b.id} onContextMenu={menu} onDoubleClick={(e) => !(e.target as HTMLElement).closest('input, button') && edit?.()}>
      <span className={`th call${live ? ' on' : ''}`}>{thumb}</span>
      <div className="nm">
        <Inline className="lbl" value={m.slug} placeholder={cfg.name || 'Call'} readOnly={!write} onCommit={(v) => setItem(editItemXml(itemXml(b), { slug: v.trim() || cfg.name }))} />
        <div className="fl">
          <Phone size={11} />
          <span className="fn">Call</span>
          {parts.map((x, i) => (
            <span key={i} className="pt">
              <i>·</i>
              {x}
            </span>
          ))}
        </div>
        <div className="ctl">
          {times.map(([k, v]) => (
            <button key={k} type="button" className="nr-dd tm" disabled={!edit} onClick={edit}>
              <span>{t(k)}</span>
              <b className="mono">{v ? shortOf(v, air, t('Day before')) : '—'}</b>
            </button>
          ))}
        </div>
      </div>
      <div className="du">
        <DurButton value={secs} title={t('Planned duration')} write={write} onCommit={(d) => setItem(editItemXml(itemXml(b), { edStart: 0, edDur: Math.round(d * 25) }))} />
        {label && <span className={`st-badge ${cls}`}>{t(label)}</span>}
      </div>
      <div className="ac">
        {edit && (
          <button type="button" className="st-icon-btn ghost" title={t('Edit')} onClick={edit}>
            <Pencil size={13} />
          </button>
        )}
        {canDelete && (
          <button type="button" className="st-icon-btn ghost" title={t('Remove')} onClick={() => setAsking(true)}>
            <Trash2 size={13} />
          </button>
        )}
      </div>
      {asking && (
        <RemoveConfirm
          thumb={thumb}
          thumbCls=" call"
          title={m.slug || cfg.name}
          info={[secs > 0 ? fmt(secs) : '', 'Call'].filter(Boolean).join(' · ')}
          extra={
            open && allowed ? (
              <label className="nr-cfx">
                <input type="checkbox" checked={revoke} onChange={(e) => setRevoke(e.target.checked)} />
                {t('Revoke the invitation')}
              </label>
            ) : null
          }
          onYes={async () => {
            if (open && allowed && revoke) {
              try {
                await callAction(b.id, 'revoke');
              } catch (e) {
                toast(why(e), 'error');
              }
            }
            const next = nextBlock(s, b.id);
            const r = await send([{ op: 'deleteBlock', story: s.id, block: b.id }]);
            if (r && useLive.getState().pick === b.id) pickBlock(next);
          }}
          onClose={() => setAsking(false)}
        />
      )}
    </div>
  );
}

// ---------- À l'antenne, dans le conducteur ----------

/** L'invité Call d'une personne à l'antenne du sujet (son icône et son état). */
export function GuestCall({ s, name }: { s: Story; name: string }) {
  const b = callBlocks(s).find((x) => callCfg(x.mos!).name === name);
  const inv = useCall((x) => (b?.mos ? x.invites[inviteId(b.mos)] : undefined));
  if (!b) return null;
  const [label, cls] = stateOf(inv?.state);
  return (
    <>
      <span className="nr-callic" title="Call">
        <Phone size={12} />
      </span>
      {label && <span className={`st-badge ${cls}`}>{t(label)}</span>}
    </>
  );
}

/** La couleur du point d'un élément Call (pastille du conducteur) et son libellé. */
export function useCallDot(b: Block): [string, string] {
  const inv = useInvite(b);
  return stateOf(inv?.state);
}

// ---------- Les heures qui suivent le sujet ----------

/** Les heures prises d'un préréglage suivent l'heure d'antenne du sujet : un sujet déplacé, un
 *  minutage changé, un conducteur à une autre heure les recalcule (sans renvoyer l'e-mail parti). */
export function CallFollow() {
  const rd = useLive((x) => x.rd);
  const stories = useLive((x) => x.stories);
  const rate = useLive((x) => x.settings.readRate);
  const invites = useCall((x) => x.invites);
  const allowed = useCallAllowed();
  const tried = useRef(new Map<string, string>());
  useEffect(() => {
    if (!rd || !allowed || !can('newsroom.write')) return;
    const id = window.setTimeout(() => {
      void (async () => {
        const now = serverNow();
        for (const s of useLive.getState().stories) {
          for (const b of callBlocks(s)) {
            const cfg = callCfg(b.mos!);
            const p = cfg.presets;
            const inv = useCall.getState().invites[cfg.id];
            if (!inv || inv.revoked || inv.state === 'expired' || !(p.send || p.opens || p.closes)) continue;
            const air = airOf(s.id);
            if (air === null) continue;
            const fixed = { send: inv.sendAt, opens: inv.opens, closes: inv.closes };
            // « Maintenant » et « à l'envoi » ne bougent plus une fois l'invitation faite.
            const pr = { send: p.send === 'now' ? '' : p.send, opens: p.opens === 'mail' && p.send === 'now' ? '' : p.opens, closes: p.closes };
            const w = timesOf(pr, air, now, fixed);
            const off = (a: number | null, x: number | null) => a !== null && x !== null && Math.abs(a - x) > 30_000;
            const moved = (cfg.air !== null && Math.abs(cfg.air - air) > 30_000) || off(w.opens, inv.opens) || off(w.closes, inv.closes) || (!inv.mailed && off(w.send, inv.sendAt));
            if (!moved || w.opens === null || w.closes === null || w.closes <= w.opens) continue;
            const key = `${b.id}:${air}:${w.send}:${w.opens}:${w.closes}`;
            if (tried.current.get(b.id) === key) continue;
            tried.current.set(b.id, key);
            try {
              await saveCall({
                story: s.id,
                block: b.id,
                name: inv.name,
                role: inv.role,
                email: inv.email,
                kind: inv.kind,
                target: inv.target,
                fmt: inv.fmt,
                air,
                send: inv.mailed || !pr.send ? null : w.send,
                opens: w.opens,
                closes: w.closes,
                presets: p,
                follow: true,
              });
            } catch {
              /* un autre essai au prochain changement */
            }
          }
        }
      })();
    }, 1500);
    return () => clearTimeout(id);
  }, [rd, stories, rate, invites, allowed]);
  return null;
}
