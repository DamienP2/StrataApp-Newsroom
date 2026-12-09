// Les plugins HTML5 (MOS 2.8.5) : ceux des réglages, ouverts depuis « ⋯ » sous le sujet, dans une
// fenêtre. Ils envoient leurs éléments par postMessage (`ncsItem`) : mis dans le sujet ouvert, ou
// à la place de l'élément qu'on y a rouvert.
import { useEffect, useRef } from 'react';
import { Film, Layers, Mic, MonitorPlay, Phone, Radio, type LucideIcon } from 'lucide-react';
import { Modal } from '@strata/ui';
import { useLive } from './live';
import { appInfo, isItem, itemXml, openPlugin, putItem, useMos, withMosId, type Plugin } from './mos';

const ICONS: Record<string, LucideIcon> = { layers: Layers, film: Film, radio: Radio, mic: Mic, phone: Phone };
export const pluginIcon = (name: string): LucideIcon => ICONS[name] ?? MonitorPlay;

/** Les plugins HTML5 des réglages (ceux des plugins Strata ont leurs boutons). */
export const ownPlugins = (plugins: Plugin[] | undefined) => (plugins ?? []).filter((p) => !p.app);

function Frame({ p }: { p: Plugin }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const origin = (() => {
    try {
      return new URL(p.url, location.href).origin;
    } catch {
      return '*';
    }
  })();
  const post = (msg: string) => ref.current?.contentWindow?.postMessage(msg, origin);
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (typeof ev.data !== 'string' || !ref.current || ev.source !== ref.current.contentWindow) return;
      if (ev.data.includes('ncsReqAppInfo')) {
        const e = useMos.getState().editing;
        const r = ref.current.getBoundingClientRect();
        post(appInfo(p, e?.plugin === p.id, { w: Math.round(r.width), h: Math.round(r.height) }));
        // L'élément rouvert : son `ncsItem`.
        if (e?.plugin === p.id) {
          const b = useLive
            .getState()
            .stories.find((s) => s.id === e.story)
            ?.blocks.find((x) => x.id === e.block);
          if (b?.mos) post(itemXml(b));
        }
      } else if (ev.data.includes('ncsItem') && isItem(ev.data)) {
        const editing = !!useMos.getState().editing;
        void putItem(withMosId(ev.data, p.mosId));
        if (editing) openPlugin(null);
      }
    };
    addEventListener('message', onMessage);
    return () => removeEventListener('message', onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.id, p.url]);
  return <iframe ref={ref} className="nr-frame" src={p.url} title={p.name} allow="clipboard-write" />;
}

/** Le plugin ouvert (un seul à la fois). */
export function PluginHost() {
  const id = useMos((s) => s.plugin);
  const p = useMos((s) => s.info?.plugins.find((x) => x.id === s.plugin));
  if (!id || !p) return null;
  const Icon = pluginIcon(p.icon);
  return (
    <Modal title={p.name} icon={<Icon size={16} />} wide onClose={() => openPlugin(null)}>
      <div className="nr-plugbody">
        <Frame key={p.id} p={p} />
      </div>
    </Modal>
  );
}
