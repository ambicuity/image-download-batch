// Small image files with stored information, built byte by byte for the tests.
const zlib = require('node:zlib');

function chunk(type, body) {
  const named = Buffer.concat([Buffer.from(type, 'latin1'), body]);
  const out = Buffer.alloc(named.length + 8);
  out.writeUInt32BE(body.length, 0);
  named.copy(out, 4);
  out.writeUInt32BE(zlib.crc32(named), named.length + 4);
  return out;
}

/** Big-endian TIFF block: artist, copyright, camera, rotation and a GPS pointer. */
function exif({ orientation = 6 } = {}) {
  const texts = [[0x010f, 'Acme'], [0x0110, 'Acme One'], [0x013b, 'Ada Example'], [0x8298, '(c) Ada Example']];
  const count = texts.length + 2;
  const directory = Buffer.alloc(2 + count * 12 + 4);
  directory.writeUInt16BE(count, 0);
  const tail = [];
  let at = 8 + directory.length;
  const entry = (i, tag, type, size, value) => {
    directory.writeUInt16BE(tag, 2 + i * 12);
    directory.writeUInt16BE(type, 4 + i * 12);
    directory.writeUInt32BE(size, 6 + i * 12);
    if (type === 3) directory.writeUInt16BE(value, 10 + i * 12); else directory.writeUInt32BE(value, 10 + i * 12);
  };
  texts.forEach(([tag, text], i) => {
    const data = Buffer.from(text + '\0');
    entry(i, tag, 2, data.length, at);
    tail.push(data);
    at += data.length;
  });
  entry(texts.length, 0x0112, 3, 1, orientation);
  entry(texts.length + 1, 0x8825, 4, 1, 8);
  return Buffer.concat([Buffer.from('MM\0*\0\0\0\b', 'latin1'), directory, ...tail]);
}

const XMP = '<x:xmpmeta><rdf:RDF><rdf:Description><dc:creator><rdf:Seq><rdf:li>Ada &amp; Co</rdf:li></rdf:Seq></dc:creator>' +
  '<xmpRights:WebStatement>https://example.com/licence</xmpRights:WebStatement></rdf:Description></rdf:RDF></x:xmpmeta>';

/** Not a valid signature, only the markers of a Content Credentials block. */
const CREDENTIALS = Buffer.concat([Buffer.from('\0\0\0\x20jumbc2pa', 'latin1'), Buffer.from('claim_generator'),
  Buffer.from([0x60 + 8]), Buffer.from('Test App'), Buffer.from('trainedAlgorithmicMedia')]);

/** Insert EXIF, XMP and credentials after a PNG's header chunk. */
function withPngInfo(png, { orientation = 1 } = {}) {
  return Buffer.concat([png.subarray(0, 33), chunk('eXIf', exif({ orientation })),
    chunk('iTXt', Buffer.concat([Buffer.from('XML:com.adobe.xmp\0\0\0\0\0'), Buffer.from(XMP)])), chunk('caBX', CREDENTIALS), png.subarray(33)]);
}

const segment = (marker, body) => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
};
/** Has the structure of a JPEG but no real picture data. */
function jpeg(options) {
  return Buffer.concat([Buffer.from([0xff, 0xd8]),
    segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), exif(options)])),
    segment(0xe1, Buffer.concat([Buffer.from('http://ns.adobe.com/xap/1.0/\0'), Buffer.from(XMP)])),
    segment(0xeb, Buffer.concat([Buffer.from('JP\0\x01\0\0\0\x01', 'latin1'), CREDENTIALS])),
    segment(0xe2, Buffer.from('ICC_PROFILE\0colours')), segment(0xfe, Buffer.from('a comment')),
    segment(0xda, Buffer.from([1, 2, 3])), Buffer.from([10, 20, 0xff, 0, 30, 0xff, 0xd9])]);
}

/** Uncompressed orange RGB TIFF. */
function tiff(width, height) {
  const entries = [[256, 3, 1, width], [257, 3, 1, height], [258, 3, 1, 8], [259, 3, 1, 1], [262, 3, 1, 2], [273, 4, 1, 0],
    [277, 3, 1, 3], [278, 3, 1, height], [279, 4, 1, width * height * 3]];
  const directory = Buffer.alloc(2 + entries.length * 12 + 4);
  directory.writeUInt16LE(entries.length, 0);
  entries.forEach(([tag, type, count, value], i) => {
    directory.writeUInt16LE(tag, 2 + i * 12);
    directory.writeUInt16LE(type, 4 + i * 12);
    directory.writeUInt32LE(count, 6 + i * 12);
    directory.writeUInt32LE(tag === 273 ? 8 + directory.length : value, 10 + i * 12);
  });
  return Buffer.concat([Buffer.from('II*\0\b\0\0\0', 'latin1'), directory, Buffer.alloc(width * height * 3, Buffer.from([240, 130, 20]))]);
}

module.exports = { exif, jpeg, tiff, withPngInfo };
