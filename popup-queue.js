/*
 * popup-queue.js — shows the worker's download queue: progress, pause, cancel,
 * and the list of failed images with a retry button.
 */
(function () {
  'use strict';

  const SUMMARY_KEY = 'imgdl_queueSummary';
  const byId = id => document.getElementById(id);

  function describe(summary) {
    const finished = summary.total - summary.queued - summary.active;
    const parts = [
      summary.done && summary.done + ' saved',
      summary.skipped && summary.skipped + ' skipped (already downloaded)',
      summary.failed && summary.failed + ' failed',
      summary.cancelled && summary.cancelled + ' cancelled',
      summary.unconverted && summary.unconverted + ' with a note'
    ].filter(Boolean);
    const isRunning = summary.queued + summary.active > 0;
    const head = isRunning ? (summary.paused ? 'Paused ' : 'Downloading ') + finished + ' of ' + summary.total : 'Finished';
    return head + (parts.length ? ': ' + parts.join(', ') : '');
  }

  function failureRow(failure) {
    const row = document.createElement('li');
    const address = document.createElement('span');
    address.className = 'queue-failures__url';
    address.textContent = failure.url;
    address.title = failure.url;
    const reason = document.createElement('span');
    reason.className = 'queue-failures__reason';
    reason.textContent = failure.error;
    row.append(address, reason);
    return row;
  }

  function render(summary) {
    const panel = byId('queuePanel');
    if (!summary || !summary.total) { panel.hidden = true; return; }
    panel.hidden = false;
    const isRunning = summary.queued + summary.active > 0;
    byId('queueStatus').textContent = describe(summary);
    byId('queueProgress').max = summary.total;
    byId('queueProgress').value = summary.total - summary.queued - summary.active;
    byId('queuePause').hidden = !isRunning;
    byId('queuePause').textContent = summary.paused ? 'Resume' : 'Pause';
    byId('queuePause').dataset.command = summary.paused ? 'queueResume' : 'queuePause';
    byId('queueCancel').hidden = !isRunning;
    byId('queueRetry').hidden = isRunning || !summary.failed;
    byId('queueClose').hidden = isRunning;
    const notes = summary.notes || [];
    byId('queueNotes').hidden = !notes.length;
    byId('queueNotes').textContent = notes.join(' ');
    byId('queueFailures').hidden = !summary.failed;
    byId('queueFailureList').replaceChildren(...summary.failures.map(failureRow));
  }

  function send(command) {
    chrome.runtime.sendMessage({ msg: command }, response => {
      const error = chrome.runtime.lastError;
      if (error || !response || !response.success) {
        ImageBatch.showMessage((error && error.message) || (response && response.error) || 'The queue did not respond.');
      } else render(response.summary);
    });
  }

  byId('queuePause').addEventListener('click', event => send(event.currentTarget.dataset.command));
  byId('queueCancel').addEventListener('click', () => send('queueCancel'));
  byId('queueRetry').addEventListener('click', () => send('queueRetry'));
  byId('queueClose').addEventListener('click', () => { byId('queuePanel').hidden = true; });

  chrome.storage.session.onChanged.addListener(changes => {
    if (changes[SUMMARY_KEY]) render(changes[SUMMARY_KEY].newValue);
  });
  // Asking the worker also wakes it, so an interrupted batch continues.
  chrome.runtime.sendMessage({ msg: 'queueStatus' }, response => {
    if (chrome.runtime.lastError || !response || !response.success) return;
    const { summary } = response;
    // Reopening the popup shows a batch that still needs attention, not an old one.
    if (summary.queued + summary.active > 0 || summary.failed) render(summary);
  });
})();
