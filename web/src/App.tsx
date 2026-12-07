// La coquille de Newsroom : barre du haut (le conducteur ouvert, qui est en ligne, l'heure du
// serveur), rail des vues, puis le conducteur et le sujet ouvert.
import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, BookUser, CalendarDays, Clapperboard, ListOrdered, Moon, Rss, ScrollText, Sun, Wrench } from 'lucide-react';
import { TopBar, UserMenu, locale, setLang, setTheme, t, useLang, type ThemePref } from '@strata/ui';
import { api } from './api';
import { ServerClock } from './clock';
import { getPref, setPref, setPrefUser, usePref } from './prefs';
import { loadMos } from './mos';
import { ElementHost } from './Elements';
import { PluginHost } from './Plugins';
import { ShowLogo, ShowsView } from './Shows';
import { useShow, watchShows } from './shows';
import { connect, loadList, onEvent, open, useLive, type Me, type Settings } from './live';
import { PeopleView } from './People';
import { Planning } from './Planning';
import { Prompter } from './Prompter';
import { RundownList } from './Rundowns';
import { RundownView } from './Rundown';
import { RundownHead } from './Head';
import { StoryView } from './Story';
import { Wires, type Wire } from './Wires';
import { Avatar } from './parts';
import { dayLabel } from './time';
import { installUndo } from './undo';

function themeNow(): 'light' | 'dark' {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

/** L'écran du plateau : le prompteur seul, qui suit le pilote (`?screen=1&rd=…`). */
const SCREEN = new URLSearchParams(location.search);
/** Le dernier conducteur ouvert a été relu (et rouvert s'il existe encore). */
let restored = false;

export function App() {
  const me = useLive((s) => s.me);
  useEffect(installUndo, []);
  useEffect(() => {
    if (SCREEN.has('screen')) {
      void (async () => {
        const m = await api<Me>('GET', '/api/me');
        setPrefUser(m.user.name || m.user.id);
        const settings = await api<Settings>('GET', '/api/settings').catch(() => useLive.getState().settings);
        useLive.setState({ me: m, settings });
        await open(SCREEN.get('rd') || getPref('rundown'));
        connect();
      })();
      return;
    }
    void (async () => {
      const m = await api<Me>('GET', '/api/me');
      setPrefUser(m.user.name || m.user.id);
      const settings = await api<Settings>('GET', '/api/settings').catch(() => useLive.getState().settings);
      useLive.setState({ me: m, settings });
      setLang((m.user.lang || 'fr') as 'fr' | 'en');
      if (m.user.theme) setTheme(m.user.theme as ThemePref);
      await loadList();
      // L'arrivée : la liste des conducteurs ouverts, pas le dernier conducteur.
      restored = true;
      await open(null);
      connect();
    })();
  }, []);
  if (!me) return null;
  if (SCREEN.has('screen')) return <Prompter screen />;
  return <Main me={me} />;
}

/** Ceux qui sont en ligne (une fois chacun), sauf soi. */
function Presence({ me }: { me: Me }) {
  const people = useLive((s) => s.people);
  const seen = new Map<string, string>();
  for (const p of people) if (p.id !== me.user.id && !seen.has(p.id)) seen.set(p.id, p.name);
  const list = [...seen.entries()];
  if (!list.length) return null;
  return (
    <div className="nr-presence" title={list.map(([, n]) => n).join(', ')}>
      {list.slice(0, 5).map(([id, name]) => (
        <Avatar key={id} id={id} name={name} />
      ))}
      {list.length > 5 && <span className="more">+{list.length - 5}</span>}
    </div>
  );
}

type View = 'rundown' | 'prompter' | 'planning' | 'wires' | 'people' | 'shows';
const VIEWS: View[] = ['rundown', 'prompter', 'planning', 'wires', 'people', 'shows'];

/** Une poignée entre deux colonnes : glisser change la largeur gardée. */
function Split({ onMove }: { onMove: (dx: number) => void }) {
  const [on, setOn] = useState(false);
  const x0 = useRef(0);
  return (
    <div
      className={`nr-split${on ? ' on' : ''}`}
      onPointerDown={(e) => {
        x0.current = e.clientX;
        setOn(true);
        e.currentTarget.setPointerCapture(e.pointerId);
        e.preventDefault();
      }}
      onPointerMove={(e) => {
        if (!on) return;
        const dx = e.clientX - x0.current;
        x0.current = e.clientX;
        if (dx) onMove(dx);
      }}
      onPointerUp={() => setOn(false)}
      onPointerCancel={() => setOn(false)}
    />
  );
}

/** L'en-tête du conducteur sur toute la largeur ; dessous, le conducteur puis le sujet ouvert,
 *  séparés par une poignée. */
function Desk() {
  const rd = useLive((s) => s.rd);
  const main = useRef<HTMLDivElement>(null);
  const [wRd, setWRd] = usePref<number>('wList', 720);
  const [size, setSize] = usePref<'' | 'l' | 'xl'>('textSize', '');
  const [follow, setFollow] = usePref<boolean>('followAir', true);
  /** N'afficher que les sujets dont un élément n'est pas prêt. */
  const [todoOnly, setTodoOnly] = useState(false);
  useEffect(() => setTodoOnly(false), [rd?.id]);
  const room = () => main.current?.clientWidth ?? 1600;
  // Les appareils, leurs plugins et les canaux : pour les éléments du sujet.
  useEffect(() => {
    void loadMos();
    const every = setInterval(() => void loadMos(), 10_000);
    return () => clearInterval(every);
  }, []);
  const view = { todoOnly, setTodoOnly, size, setSize, follow, setFollow };
  return (
    <div className="nr-desk">
      {rd && <RundownHead view={view} />}
      <div ref={main} className="nr-deskrow">
        <RundownView width={rd ? wRd : undefined} view={view} />
        {rd && <Split onMove={(dx) => setWRd((w) => Math.round(Math.max(260, Math.min(room() - 320, w + dx))))} />}
        {rd && <StoryView />}
      </div>
    </div>
  );
}

/** Les dépêches arrivées depuis la dernière fois qu'on les a regardées. */
function useUnread(looking: boolean) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (looking) {
      setN(0);
      return;
    }
    const count = () =>
      void api<{ wires: Wire[] }>('GET', '/api/wires')
        .then((r) => {
          const seen = Number(getPref('wiresSeen') || 0);
          setN(r.wires.filter((w) => w.at > seen).length);
        })
        .catch(() => {});
    count();
    return onEvent('wires', count);
  }, [looking]);
  return n;
}

function seenWires(at: number) {
  if (at > Number(getPref('wiresSeen') || 0)) setPref('wiresSeen', String(at));
}

function Main({ me }: { me: Me }) {
  useLang();
  const rd = useLive((s) => s.rd);
  const online = useLive((s) => s.online);
  const [theme, setThemeState] = useState(themeNow());
  const [view, setView] = useState<View>(() => {
    const v = getPref('view') as View;
    return VIEWS.includes(v) ? v : 'rundown';
  });
  const go = (v: View) => {
    setView(v);
    setPref('view', v);
  };
  const unread = useUnread(view === 'wires');
  const show = useShow();
  useEffect(watchShows, []);
  useEffect(() => {
    // Pas avant d'avoir rouvert le dernier : rien d'ouvert au démarrage ne veut pas dire fermé.
    if (restored) setPref('rundown', rd?.id ?? null);
  }, [rd?.id]);
  const toCore = me.user.admin
    ? () => {
        try {
          location.href = new URL('reglages/applis/newsroom', new URL(me.cockpit || '/', location.href)).toString();
        } catch {
          location.href = '/reglages/applis/newsroom';
        }
      }
    : undefined;
  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    setThemeState(next);
  };
  return (
    <div className="nr-app">
      <TopBar
        module="Newsroom"
        end={
          <>
            <Presence me={me} />
            <ServerClock name={me.server} />
            <button type="button" className="st-icon-btn ghost" title={t('Theme')} onClick={toggleTheme}>
              {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
            </button>
            <UserMenu name={me.user.display || me.user.name} role={me.user.admin ? t('Server administrator') : undefined} named onSignOut={() => (location.href = '/')} />
          </>
        }
      >
        <div className="nr-title">
          {view === 'people' ? (
            t('Directory')
          ) : view === 'shows' ? (
            t('Shows')
          ) : rd && view !== 'rundown' ? (
            <>
              <ShowLogo show={show} size={20} />
              {rd.name} <small>{rd.template ? t('Template') : dayLabel(rd.day, locale())}</small>
            </>
          ) : rd ? null : (
            t('Rundowns')
          )}
        </div>
      </TopBar>
      {!online && <div className="nr-offline">{t('Reconnecting…')}</div>}
      <div className="nr-body">
        <aside className="nr-rail" aria-label={t('Views')}>
          <button type="button" className={view === 'rundown' ? 'on' : ''} title={t('Rundowns')} aria-label={t('Rundowns')} onClick={() => (view === 'rundown' && rd ? void open(null) : go('rundown'))}>
            <ListOrdered size={19} />
          </button>
          <button type="button" className={view === 'planning' ? 'on' : ''} title={t('Planning')} aria-label={t('Planning')} onClick={() => go('planning')}>
            <CalendarDays size={18} />
          </button>
          <button type="button" className={view === 'wires' ? 'on' : ''} title={t('Wires')} aria-label={t('Wires')} onClick={() => go('wires')}>
            <Rss size={18} />
            {unread > 0 && <span className="nr-badge">{unread > 99 ? '99+' : unread}</span>}
          </button>
          <button type="button" className={view === 'shows' ? 'on' : ''} title={t('Shows')} aria-label={t('Shows')} onClick={() => go('shows')}>
            <Clapperboard size={18} />
          </button>
          <button type="button" className={view === 'people' ? 'on' : ''} title={t('Directory')} aria-label={t('Directory')} onClick={() => go('people')}>
            <BookUser size={18} />
          </button>
          <span className="nr-rail-sep" />
          <button type="button" className={view === 'prompter' ? 'on' : ''} title={t('Prompter')} aria-label={t('Prompter')} onClick={() => go('prompter')}>
            <ScrollText size={18} />
          </button>
          <span className="st-spacer" />
          <span className="nr-rail-sep" />
          {toCore && (
            <button type="button" title={t('Settings (in Strata Core)')} aria-label={t('Settings (in Strata Core)')} onClick={toCore}>
              <Wrench size={18} />
              <ArrowUpRight size={10} className="nr-out" />
            </button>
          )}
        </aside>
        <main className="nr-main">
          {view === 'people' ? (
            <PeopleView />
          ) : view === 'shows' ? (
            <ShowsView />
          ) : view === 'planning' ? (
            <Planning toRundown={() => go('rundown')} />
          ) : view === 'wires' ? (
            <Wires toRundown={() => go('rundown')} onSeen={seenWires} />
          ) : view === 'prompter' && rd ? (
            <Prompter />
          ) : rd || view === 'prompter' ? (
            <Desk />
          ) : (
            <RundownList />
          )}
        </main>
      </div>
      <ElementHost />
      <PluginHost />
    </div>
  );
}
