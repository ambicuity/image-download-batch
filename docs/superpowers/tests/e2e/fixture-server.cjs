// Local website used by the end-to-end tests. Images are generated, so nothing is fetched
// from the internet.
const http = require('node:http');
const zlib = require('node:zlib');
const fs = require('node:fs');
const path = require('node:path');
const samples = require('../sample-images.cjs');

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = data => (data.reduce((c, byte) => crcTable[(c ^ byte) & 255] ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc(body), body.length + 4);
  return out;
}
/** Encode an RGB PNG from a function of relative position (0..1). */
function png(width, height, color) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      raw.set(color(x / width, y / height), y * (width * 3 + 1) + 1 + x * 3);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const gradient = x => [230 - x * 200, 120, 40 + x * 100];
const rings = (x, y) => { const v = Math.sin(Math.hypot(x - 0.5, y - 0.5) * 30) * 100 + 128; return [v, 255 - v, 90]; };
const noise = () => [Math.random() * 256, Math.random() * 256, Math.random() * 256];
const feed = n => () => [(n * 53) % 256, (n * 97) % 256, (n * 29) % 256];

const images = {
  '/img/large.png': png(800, 600, gradient),
  '/img/small.png': png(200, 150, gradient),
  '/img/rings.png': png(500, 500, rings),
  '/img/icon.png': png(24, 24, feed(3)),
  '/img/mask.png': png(120, 120, feed(5)),
  '/img/pseudo.png': png(130, 130, feed(7)),
  '/img/second-tab.png': png(300, 300, feed(9)),
  // Noise does not compress: about 12 MB, larger than Chrome's 2 MB URL limit.
  '/img/huge.png': png(2000, 2000, noise)
};

const GALLERY = `<!doctype html><title>Gallery / Test</title>
<style>#m{width:120px;height:120px;-webkit-mask-image:url(/img/mask.png)}#p::before{content:url(/img/pseudo.png)}</style>
<img src="/img/large.png" alt="Orange sunset"><img src="/img/small.png"><img src="/img/rings.png">
<img src="/img/icon.png"><div id="m"></div><div id="p"></div>
<a href="/img/photo.jxl">JPEG XL</a><canvas id="c" width="90" height="70"></canvas><img id="b" alt="From a blob">
<script>const x=c.getContext('2d');x.fillStyle='teal';x.fillRect(0,0,90,70);
fetch('/img/rings.png').then(r=>r.blob()).then(v=>{b.src=URL.createObjectURL(v)})</script>`;

// Loads 5 images per batch, 6 batches, and drops the first ones again.
const FEED = `<!doctype html><title>Feed</title><style>img{display:block;width:300px;height:300px}</style><main></main>
<script>let n=0;const main=document.querySelector('main');function more(){for(let i=0;i<5&&n<30;i++){const e=new Image();e.src='/feed/'+(++n)+'.png';main.append(e)}
if(main.children.length>20)for(let i=0;i<5;i++)main.children[i].removeAttribute('src')}
more();addEventListener('scroll',()=>{if(innerHeight+scrollY>document.documentElement.scrollHeight-200)more()})</script>`;

const flat = (r, g, b) => png(200, 200, () => [r, g, b]);
Object.assign(images, {
  '/img/red.png': flat(214, 40, 40), '/img/blue.png': flat(40, 90, 214), '/img/green.png': flat(50, 160, 70),
  '/img/signed.png': samples.withPngInfo(png(400, 300, gradient)),
  '/img/plain.png': png(300, 300, rings)
});

const TINY = png(9, 9, feed(4));
const page = (title, body) => '<!doctype html><meta charset="utf-8"><title>' + title + '</title>' + body;
const PAGES = {
  '/gallery': GALLERY,
  '/feed': FEED,
  '/second': page('Second', '<img src="/img/second-tab.png">'),
  '/signed': page('Signed', `<img src="/img/signed.png" alt="Signed"><img src="/img/plain.png">
    <script type="application/ld+json">{"@graph":[{"@type":"ImageObject","contentUrl":"/img/plain.png",
    "license":"https://example.com/licence","creator":{"@type":"Person","name":"Ada Example"}}]}</script>
    <script type="application/ld+json">{broken</script>`),
  '/colors': page('Colours', '<img src="/img/red.png"><img src="/img/blue.png"><img src="/img/green.png">'),
  '/live': page('Live', '<main><img src="/img/red.png"></main>'),
  '/formats': page('Formats', '<a href="/img/photo.tiff">TIFF</a><a href="/sample/a.heic">HEIC</a><img src="/img/rings.png">'),
  '/shop': page('Shop', '<header><img src="/img/icon.png"></header><section class="photos"><img src="/img/red_thumb.png"><img src="/img/blue_thumb.png"></section>'),
  '/many': page('Many', '<main></main><script>for(let i=1;i<=3000;i++){const e=new Image(9,9);e.loading="lazy";e.src="/tiny/"+i+".png";document.body.append(e)}</script>'),
  // The links under "account" must never be opened.
  '/album': page('Album', [1, 2, 3, 4].map(n => `<a href="/album/${n}"><img src="/tiny/${n}.png"></a>`).join('') +
    '<a href="/album/moved"><img src="/tiny/5.png"></a><a href="/item/%64elete/5"><img src="/tiny/6.png"></a>' +
    '<a href="/account/logout"><img src="/img/icon.png"></a><a href="https://other.example/x"><img src="/img/icon.png"></a><a href="/album/page/2">Next ›</a>'),
  '/album/page/2': page('Album 2', '<img src="/img/red.png"><a rel="next" href="/album/page/3">3</a>'),
  '/album/page/3': page('Album 3', '<img src="/img/blue.png"><a rel="next" href="/album/page/2">back</a>')
};
[1, 2, 3, 4].forEach(n => { PAGES['/album/' + n] = page('Photo ' + n, `<img src="/img/icon.png"><img data-src="/feed/${100 + n}.png" alt="Photo ${n}">`); });

function start() {
  let brokenFixed = false;
  const requests = [];
  const foreignCookies = [];
  const server = http.createServer((request, response) => {
    const url = request.url.split('?')[0];
    requests.push(url);
    if (url === '/other-site') foreignCookies.push(request.headers.cookie || '');
    const send = (status, type, body) => {
      response.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(body) });
      response.end(request.method === 'HEAD' ? undefined : body);
    };
    const feedMatch = url.match(/^\/feed\/(\d+)\.png$/);
    const slowMatch = url.match(/^\/slow\/(\d+)\.png$/);
    if (url === '/album/moved') {
      // The same server under another name, which makes it another website.
      response.writeHead(302, { location: 'http://localhost:' + server.address().port + '/other-site' });
      response.end();
    } else if (images[url]) send(200, 'image/png', images[url]);
    else if (feedMatch) send(200, 'image/png', png(300, 300, feed(Number(feedMatch[1]))));
    else if (slowMatch) setTimeout(() => send(200, 'image/png', images['/img/icon.png']), 700);
    else if (url === '/img/broken.png') brokenFixed ? send(200, 'image/png', images['/img/icon.png']) : send(403, 'text/plain', 'no');
    else if (url.startsWith('/tiny/')) send(200, 'image/png', TINY);
    else if (url.endsWith('_thumb.png')) send(200, 'image/png', TINY);
    else if (url === '/img/photo.tiff') send(200, 'image/tiff', samples.tiff(120, 80));
    else if (url.startsWith('/sample/') && process.env.SAMPLES) send(200, 'image/heic', fs.readFileSync(path.join(process.env.SAMPLES, path.basename(url))));
    else if (PAGES[url]) send(200, 'text/html', PAGES[url]);
    else send(404, 'text/plain', 'missing');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({
    origin: 'http://127.0.0.1:' + server.address().port,
    requests, foreignCookies,
    fixBroken: () => { brokenFixed = true; },
    close: () => server.close()
  })));
}
module.exports = { start };
