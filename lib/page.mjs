import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

const asset = (name) => new URL('../public/' + name, import.meta.url);
const template = asset('index.html');
const stylesheet = asset('styles.css');
const symbols = asset('icons.svg');
const covers = ['cornwall.jpg', 'habits.jpg', 'museum.jpg'].map(asset);
let cached;

// Embed the local artwork and icons once, even when the lesson also appears in history.
function buildPage() {
  const version = [template, stylesheet, symbols, ...covers].map((file) => statSync(file).mtimeMs).join('/');
  if (cached?.version === version) return cached;
  let css = readFileSync(stylesheet, 'utf8');
  for (const file of covers) {
    const name = file.pathname.split('/').pop();
    css = css.replace('/' + name, 'data:image/jpeg;base64,' + readFileSync(file, 'base64'));
  }
  const html = readFileSync(template, 'utf8')
    .replace('<!-- local-styles -->', () => '<style>' + css + '</style>')
    .replace('<!-- local-symbols -->', () => readFileSync(symbols, 'utf8'));
  const hash = createHash('sha256').update(css).digest('base64');
  const etag = '"' + createHash('sha256').update(html).digest('hex') + '"';
  cached = { version, body: Buffer.from(html), hash, etag };
  return cached;
}

export function servePage(request, response) {
  const { hash, body, etag } = buildPage();
  const policy = response.getHeader('Content-Security-Policy') + "; style-src 'self' 'sha256-" + hash + "'";
  response.setHeader('Content-Security-Policy', policy);
  response.setHeader('Cache-Control', 'no-cache');
  response.setHeader('ETag', etag);
  if (request.headers['if-none-match'] === etag) return response.writeHead(304).end();
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': body.length });
  response.end(request.method === 'HEAD' ? undefined : body);
}
