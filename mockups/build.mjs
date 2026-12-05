// Construit mockups/newsroom.html (un seul fichier, sans rien à charger) depuis mockups/src/newsroom.html :
// le CSS de Strata (@strata/ui : jetons, base, composants, police Inter), le F de la signature et les
// icônes lucide nommées dans la maquette. Il lit un Strata Core voisin (STRATA_CORE, ../StrataCore par défaut).
// Usage : node mockups/build.mjs
import fs from 'node:fs';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const core = path.resolve(process.env.STRATA_CORE || path.join(here, '..', '..', 'StrataCore'));
const styles = path.join(core, 'packages/ui/src/styles');
const icons = path.join(core, 'web/node_modules/lucide-react/dist/esm/icons');

// node mockups/build.mjs v2 : mockups/src/v2.html → mockups/v2.html (toujours sombre).
const page = process.argv[2] || 'newsroom';
let html = fs.readFileSync(path.join(here, 'src', `${page}.html`), 'utf8');
let css = ['fonts.css', 'tokens.css', 'base.css', 'components.css', 'media.css'].map((f) => fs.readFileSync(path.join(styles, f), 'utf8')).join('\n');
css = css.replace(/url\('\.\/fonts\/([a-z0-9-]+\.woff2)'\)/g, (_, f) => `url(data:font/woff2;base64,${fs.readFileSync(path.join(styles, 'fonts', f)).toString('base64')})`);
html = html.replace('/*CSS*/', () => css);
const F = fs.readFileSync(path.join(core, 'packages/ui/src/components/Brand.tsx'), 'utf8').match(/const F = '([^']+)'/)[1];
html = html.replace('/*F*/', F);
const names = new Set([...html.matchAll(/'([a-z0-9]+(?:-[a-z0-9]+)*)'/g)].map((m) => m[1]).filter((n) => fs.existsSync(path.join(icons, `${n}.mjs`))));
const map = {};
for (const n of names) {
  let src = fs.readFileSync(path.join(icons, `${n}.mjs`), 'utf8');
  const alias = src.match(/export \{ default \} from '\.\/([a-z0-9-]+)\.mjs'/);
  if (alias) src = fs.readFileSync(path.join(icons, `${alias[1]}.mjs`), 'utf8');
  const { node } = new Function(`return ${src.match(/const __iconData = (\{[\s\S]*?\n\});/)[1]}`)();
  map[n] = node.map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).filter(([k]) => k !== 'key').map(([k, v]) => `${k}="${v}"`).join(' ')}/>`).join('');
}
html = html.replace('/*ICONS*/{}', JSON.stringify(map));
if (page === 'v2') html = html.replaceAll("[data-theme='light']", "[data-theme='never']");
fs.writeFileSync(path.join(here, `${page}.html`), html);
console.log(`${page}.html : ${names.size} icônes, ${(html.length / 1024).toFixed(0)} Ko`);
