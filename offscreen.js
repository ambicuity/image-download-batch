/* offscreen.js — runs codecs.js for the worker and the popup, one job at a time. */
(function () {
  'use strict';

  const IDLE_CLOSE_MS = 60000;
  const channel = new BroadcastChannel(Codecs.CHANNEL);
  let jobs = Promise.resolve();
  let pending = 0;
  let idleTimer = setTimeout(() => window.close(), IDLE_CLOSE_MS);

  async function work({ id, operation, payload }) {
    try {
      channel.postMessage({ replyTo: id, result: await Codecs.OPERATIONS[operation](payload) });
    } catch (error) {
      channel.postMessage({ replyTo: id, error: error.message || 'The conversion failed.' });
    } finally {
      pending--;
      // WebAssembly memory never shrinks, so do not keep it once idle.
      if (!pending) idleTimer = setTimeout(() => window.close(), IDLE_CLOSE_MS);
    }
  }

  channel.onmessage = ({ data }) => {
    if (!data || !data.id || !Object.hasOwn(Codecs.OPERATIONS, data.operation)) return;
    clearTimeout(idleTimer);
    pending++;
    channel.postMessage({ replyTo: data.id, accepted: true });
    jobs = jobs.then(() => work(data));
  };
})();
