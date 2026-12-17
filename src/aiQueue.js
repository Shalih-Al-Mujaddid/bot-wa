'use strict';

// Batas global permintaan AI agar lonjakan pesan tidak membuka terlalu banyak
// koneksi provider sekaligus. Antrean dibatasi agar penggunaan memori tetap stabil.
const config = require('./config');
let active = 0;
const pending = [];

function drain() {
  while (active < config.aiQueue.concurrency && pending.length) {
    const job = pending.shift();
    active += 1;
    Promise.resolve()
      .then(job.task)
      .then(job.resolve, job.reject)
      .finally(() => {
        active -= 1;
        drain();
      });
  }
}

function run(task) {
  if (typeof task !== 'function') return Promise.reject(new TypeError('AI queue task must be a function'));
  if (pending.length >= config.aiQueue.maxPending) {
    const error = new Error('AI queue is full');
    error.code = 'AI_QUEUE_FULL';
    return Promise.reject(error);
  }
  return new Promise((resolve, reject) => {
    pending.push({ task, resolve, reject });
    drain();
  });
}

function stats() {
  return { active, pending: pending.length, concurrency: config.aiQueue.concurrency, maxPending: config.aiQueue.maxPending };
}

module.exports = { run, stats };
