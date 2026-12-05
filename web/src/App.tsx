// La coquille de Newsroom : barre du haut (le conducteur ouvert, qui est en ligne, l'heure du
// serveur), rail des vues, puis le conducteur et le sujet ouvert.
import { useEffect, useState } from 'react';
import { ArrowUpRight, ListOrdered, Moon, ScrollText, Sun, Wrench } from 'lucide-react';
import { TopBar, UserMenu, locale, setLang, setTheme, t, useLang, type ThemePref } from '@strata/ui';
import { api } from './api';
import { ServerClock } from './clock';
import { getPref, setPref, setPrefUser } from './prefs';
import { connect, loadList, open, useLive, type Me, type Settings } from './live';
import { Panel } from './Panel';
import { Prompter } from './Prompter';
import { RundownView } from './Rundown';
import { StoryView } from './Story';
import { Avatar } from './parts';
import { dayLabel } from './time';

function themeNow(): 'light' | 'dark' {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

/** L'écran du plateau : le prompteur seul, qui suit le pilote (`?screen=1&rd=…`). */
const SCREEN = new URLSearchParams(location.search);

export function App() {
  const me = useLive((s) => s.me);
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
      const last = getPref('rundown');
      const list = useLive.getState().list;
      await open(last && list.some((r) => r.id === last) ? last : null);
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

function Main({ me }: { me: Me }) {
  useLang();
  const rd = useLive((s) => s.rd);
  const online = useLive((s) => s.online);
  const [theme, setThemeState] = useState(themeNow());
  const [view, setView] = useState(getPref('view') === 'prompter' ? 'prompter' : 'rundown');
  const go = (v: 'rundown' | 'prompter') => {
    setView(v);
    setPref('view', v);
  };
  useEffect(() => {
    setPref('rundown', rd?.id ?? null);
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
          {rd ? (
            <>
              {rd.name} <small>{dayLabel(rd.day, locale())}</small>
            </>
          ) : (
            t('Rundowns')
          )}
        </div>
      </TopBar>
      {!online && <div className="nr-offline">{t('Reconnecting…')}</div>}
      <div className="nr-body">
        <aside className="nr-rail" aria-label={t('Views')}>
          <button type="button" className={view === 'rundown' ? 'on' : ''} title={t('Rundowns')} aria-label={t('Rundowns')} onClick={() => go('rundown')}>
            <ListOrdered size={19} />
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
          {view === 'prompter' && rd ? (
            <Prompter />
          ) : (
            <>
              <RundownView />
              {rd && <StoryView />}
              {rd && <Panel />}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
