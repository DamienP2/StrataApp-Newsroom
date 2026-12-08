// Annuler et rétablir (Cmd/Ctrl+Z, Maj+Cmd/Ctrl+Z ou Ctrl+Y) : les dernières actions de cette
// personne sur le conducteur ouvert. Chaque changement envoyé garde son inverse, calculé d'après
// l'état d'avant ; un morceau ou un sujet retiré revient tel quel, à sa place. La frappe dans un
// champ garde l'annulation du navigateur.
import { t, toast } from '@strata/ui';
import { send, setRecorder, useLive, type Op, type Rundown, type Story } from './live';
import { airAudio, airEnd, itemXml } from './mos';

interface State {
  rd: Rundown;
  stories: Story[];
}

const undos: Op[][] = [];
const redos: Op[][] = [];
let rdOf = '';
const MAX = 100;

const heldByKind = (s: Story) => (useLive.getState().settings.heldKinds ?? []).includes(s.kind);

/** L'opposé d'un changement, d'après l'état d'avant (null : il ne se défait pas). */
function inverse(op: Op, st: State, created: () => string | undefined): Op[] | null {
  const story = (id: string) => st.stories.find((s) => s.id === id);
  const nextStory = (id: string) => {
    const o = st.rd.order;
    const i = o.indexOf(id);
    return i >= 0 ? (o[i + 1] ?? null) : null;
  };
  const block = (sid: string, bid: string) => story(sid)?.blocks.find((b) => b.id === bid);
  const nextBlock = (sid: string, bid: string) => {
    const bs = story(sid)?.blocks ?? [];
    const i = bs.findIndex((b) => b.id === bid);
    return i >= 0 ? (bs[i + 1]?.id ?? null) : null;
  };
  switch (op.op) {
    case 'patchStory': {
      const s = story(op.id);
      if (!s) return null;
      const f = op.fields;
      const back: Extract<Op, { op: 'patchStory' }>['fields'] = {};
      if ('slug' in f) back.slug = s.slug;
      if ('kind' in f) back.kind = s.kind;
      if ('plan' in f) back.plan = s.plan;
      if ('status' in f) back.status = s.status;
      if ('float' in f) back.float = s.float;
      if ('prep' in f) back.prep = !!s.prep;
      if ('hold' in f) back.hold = s.hold ?? heldByKind(s);
      if ('presenter' in f || 'onAir' in f) back.onAir = s.onAir ?? [];
      if ('assignee' in f || 'crew' in f) back.crew = s.crew ?? [];
      return [{ op: 'patchStory', id: op.id, fields: back }];
    }
    case 'addStory':
    case 'addJingle': {
      const id = created();
      return id ? [{ op: 'deleteStory', id }] : null;
    }
    case 'deleteStory': {
      const s = story(op.id);
      return s ? [{ op: 'restoreStory', story: s, before: nextStory(op.id) }] : null;
    }
    case 'restoreStory':
      return [{ op: 'deleteStory', id: op.story.id }];
    case 'moveStory':
      return story(op.id) ? [{ op: 'moveStory', id: op.id, before: nextStory(op.id) }] : null;
    case 'addBlock':
    case 'addMos':
    case 'addElement': {
      const id = created();
      return id ? [{ op: 'deleteBlock', story: op.story, block: id }] : null;
    }
    case 'deleteBlock': {
      const b = block(op.story, op.block);
      return b ? [{ op: 'restoreBlock', story: op.story, block: b, before: nextBlock(op.story, op.block) }] : null;
    }
    case 'restoreBlock':
      return [{ op: 'deleteBlock', story: op.story, block: op.block.id }];
    case 'moveBlock':
      return block(op.story, op.block) ? [{ op: 'moveBlock', story: op.story, block: op.block, before: nextBlock(op.story, op.block) }] : null;
    case 'setBlock': {
      const b = block(op.story, op.block);
      if (!b) return null;
      return [{ op: 'setBlock', story: op.story, block: op.block, ...(op.text !== undefined ? { text: b.text } : {}), ...(op.cam !== undefined ? { cam: b.cam } : {}) }];
    }
    case 'setElement': {
      const m = block(op.story, op.block)?.mos;
      if (!m) return null;
      const secs = m.tb ? Math.round(m.dur / m.tb) : 0;
      return [{ op: 'setElement', story: op.story, block: op.block, slug: m.slug, secs, source: m.source ?? '', channel: m.channel, end: airEnd(m.metadata), audio: airAudio(m.metadata) }];
    }
    case 'trimMos': {
      const m = block(op.story, op.block)?.mos;
      return m ? [{ op: 'trimMos', story: op.story, block: op.block, edStart: m.edStart ?? 0, edDur: m.edDur ?? 0 }] : null;
    }
    case 'replaceMos': {
      const b = block(op.story, op.block);
      return b?.mos ? [{ op: 'replaceMos', story: op.story, block: op.block, xml: itemXml(b), kind: b.mos.kind }] : null;
    }
    case 'patchRundown': {
      if ('mos' in op) return null;
      const r = st.rd;
      const back: Extract<Op, { op: 'patchRundown' }> = { op: 'patchRundown' };
      if ('name' in op) back.name = r.name;
      if ('day' in op) back.day = r.day;
      if ('start' in op) back.start = r.start;
      if ('end' in op) back.end = r.end;
      if ('presenters' in op) back.presenters = r.presenters ?? [];
      if ('room' in op) back.room = r.room ?? '';
      if ('show' in op) back.show = r.show ?? '';
      return [back];
    }
    default:
      return null;
  }
}

/** Les opposés d'une suite de changements, dans l'ordre inverse. */
function inverseAll(ops: Op[], st: State, created: string[]): Op[] | null {
  const ids = [...created];
  const out: Op[][] = [];
  for (const op of ops) {
    const inv = inverse(op, st, () => (['addStory', 'addJingle', 'addBlock', 'addMos', 'addElement'].includes(op.op) ? ids.shift() : undefined));
    if (inv) out.push(inv);
  }
  return out.length ? out.reverse().flat() : null;
}

function sameRundown(st: State) {
  if (st.rd.id === rdOf) return;
  rdOf = st.rd.id;
  undos.length = 0;
  redos.length = 0;
}

setRecorder((ops, before, created, join) => {
  sameRundown(before);
  const inv = inverseAll(ops, before, created);
  if (!inv) return;
  // Avec l'ajout de cette ligne (s'il est le dernier) : un seul Annuler pour les deux.
  const top = undos[undos.length - 1];
  if (join && top?.some((o) => o.op === 'deleteStory' && o.id === join)) {
    undos[undos.length - 1] = [...inv, ...top];
    redos.length = 0;
    return;
  }
  undos.push(inv);
  if (undos.length > MAX) undos.shift();
  redos.length = 0;
});

async function step(from: Op[][], to: Op[][], done: string) {
  const { rd, stories } = useLive.getState();
  if (!rd) return;
  sameRundown({ rd, stories });
  const ops = from.pop();
  if (!ops) return;
  const back = inverseAll(ops, { rd, stories }, []);
  const r = await send(ops, { record: false });
  if (!r) return;
  if (back) to.push(back);
  toast(t(done));
}

export const undo = () => step(undos, redos, 'Undone');
export const redo = () => step(redos, undos, 'Redone');

/** Les raccourcis, hors des champs (où le navigateur défait la frappe) et des fenêtres. */
export function installUndo() {
  const key = (e: KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    const isUndo = k === 'z' && !e.shiftKey;
    const isRedo = (k === 'z' && e.shiftKey) || (k === 'y' && e.ctrlKey && !e.shiftKey);
    if (!isUndo && !isRedo) return;
    const el = e.target as HTMLElement | null;
    if (el?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
    if (document.querySelector('.st-modal-back, .nr-ovl, .nr-pop')) return;
    e.preventDefault();
    void (isUndo ? undo() : redo());
  };
  addEventListener('keydown', key);
  return () => removeEventListener('keydown', key);
}
