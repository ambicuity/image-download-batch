/*
 * filterTools.js — pure helpers behind the grid filters, the "paste URLs"
 * dialog and the CSV/JSON manifest. No DOM and no chrome.* access, so every
 * function is unit-tested in Node.
 */
(function () {
  'use strict';

  const REGEX_QUERY = /^\/(.+)\/([imsu]*)$/;
  const BYTES_PER_KB = 1024;
  // Spreadsheet programs execute cells that start with one of these.
  const FORMULA_START = /^[=+\-@\t\r]/;
  const CSV_COLUMNS = ['index', 'filename', 'url', 'alt', 'width', 'height', 'type', 'bytes', 'pageTitle', 'pageUrl',
    'creator', 'copyright', 'license', 'contentCredentials', 'caption', 'group', 'text'];

  /**
   * Parse the URL filter. "/re/i" is a regular expression; otherwise words are
   * combined with AND and "-word" excludes.
   * @param {string} text
   * @returns {{regex: RegExp|null, include: string[], exclude: string[], error: string}}
   */
  function parseQuery(text) {
    const value = String(text || '').trim();
    const empty = { regex: null, include: [], exclude: [], error: '' };
    const asRegex = value.match(REGEX_QUERY);
    if (asRegex) {
      try {
        return { ...empty, regex: new RegExp(asRegex[1], asRegex[2]) };
      } catch (error) {
        // "/images/" style paths are valid patterns, so only real syntax errors land here.
        return { ...empty, error: error.message };
      }
    }
    const words = value.toLowerCase().split(/\s+/).filter(Boolean);
    return {
      ...empty,
      include: words.filter(word => !(word.length > 1 && word[0] === '-')),
      exclude: words.filter(word => word.length > 1 && word[0] === '-').map(word => word.slice(1))
    };
  }

  /** True when any of the texts satisfies the parsed query. */
  function matchesQuery(query, texts) {
    const values = texts.filter(Boolean).map(String);
    if (query.error) return true;
    if (query.regex) return values.some(value => query.regex.test(value));
    const haystack = values.join('\n').toLowerCase();
    return query.include.every(word => haystack.includes(word)) &&
      !query.exclude.some(word => haystack.includes(word));
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes < BYTES_PER_KB) return bytes + ' B';
    const kb = bytes / BYTES_PER_KB;
    if (kb < BYTES_PER_KB) return (kb < 10 ? kb.toFixed(1) : Math.round(kb)) + ' KB';
    return (kb / BYTES_PER_KB).toFixed(1) + ' MB';
  }

  /**
   * Extract downloadable URLs from pasted text, one or more per line.
   * @returns {{urls: string[], rejected: number}}
   */
  function parseUrlList(text) {
    const parts = String(text || '').split(/\s+/).filter(Boolean);
    const valid = parts.map(part => {
      if (/^data:image\//i.test(part)) return part;
      try {
        const url = new URL(part);
        return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
      } catch (error) {
        return '';
      }
    }).filter(Boolean);
    return { urls: [...new Set(valid)], rejected: parts.length - valid.length };
  }

  function csvCell(value) {
    const text = value == null ? '' : String(value);
    const safe = typeof value === 'string' && FORMULA_START.test(text) ? "'" + text : text;
    return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
  }

  function toCsv(rows) {
    const lines = rows.map(row => CSV_COLUMNS.map(column => csvCell(row[column])).join(','));
    return [CSV_COLUMNS.join(','), ...lines].join('\r\n') + '\r\n';
  }

  /**
   * Keep only settings this version knows, with the expected type.
   * @param {unknown} data — parsed settings file
   * @param {Object<string, string>} schema — storage key -> typeof value
   */
  function pickValidSettings(data, schema) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
    return Object.fromEntries(Object.entries(schema)
      .filter(([key, type]) => Object.hasOwn(data, key) && data[key] !== null && typeof data[key] === type &&
        !Array.isArray(data[key]))
      .map(([key]) => [key, data[key]]));
  }

  const RULE_FIELDS = ['include', 'exclude'];
  const MAX_RULE_LENGTH = 1000;

  /**
   * Website rules from a settings file. Address replacements are left out: a
   * file from someone else could use them to send image addresses elsewhere.
   * @returns {{rules: object, hasDropped: boolean}}
   */
  function cleanImportedRules(rules) {
    const isText = value => typeof value === 'string' && value.length <= MAX_RULE_LENGTH;
    const entries = Object.entries(rules).filter(([host, rule]) => /^[a-z0-9.-]{1,253}$/i.test(host) && rule && typeof rule === 'object');
    const cleaned = entries.map(([host, rule]) => [host, Object.fromEntries(RULE_FIELDS.filter(field => rule[field] && isText(rule[field]))
      .map(field => [field, rule[field]]))]).filter(([, rule]) => Object.keys(rule).length);
    return { rules: Object.fromEntries(cleaned), hasDropped: entries.some(([, rule]) => !!rule.find) };
  }

  const api = { cleanImportedRules, parseQuery, matchesQuery, formatBytes, parseUrlList, toCsv, pickValidSettings };
  globalThis.FilterTools = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
