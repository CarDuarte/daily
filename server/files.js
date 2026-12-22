// Files on tasks. They can hold personal data, so:
//
// - They only travel through this server, which checks each time that someone is signed in and can
//   see the task. No file has a link that works without that.
// - Each file is encrypted with a key of its own before it is stored, under an id instead of its
//   name. The keys are in the database, so the file storage by itself gives nothing away.
// - A deleted file, or one whose task was deleted, loses its key and contents after a day; until
//   then it can be brought back. Backups and exports never contain the contents.
//
// Files travel in parts, because Vercel takes requests of up to 4.5 MB.

import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import express from 'express';
import { HttpError } from './storage/records.js';

const PART_BYTES = 4_000_000;
const MAX_BYTES = 25_000_000;
const REMOVE_AT_ONCE = 100;

/** Shown in the browser; everything else is downloaded, because a web page or script could act as the person opening it. */
const SHOWN = new Map([
  ['pdf', 'application/pdf'],
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['txt', 'text/plain; charset=utf-8'],
]);

const megabytes = (bytes) => `${Math.floor(bytes / 1_000_000)} MB`;
const pathOf = (id, index) => `files/${id}/${index}`;
const pathsOf = ({ id, parts }) => Array.from({ length: parts }, (_, index) => pathOf(id, index));

/** What a part is, so one can't be put in the place of another. */
const labelOf = (id, index, parts) => Buffer.from(`${id}/${index}/${parts}`);

function encrypt(key, bytes, label) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), iv);
  cipher.setAAD(label);
  return Buffer.concat([iv, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
}

function decrypt(key, stored, label) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64'), stored.subarray(0, 12));
  decipher.setAAD(label);
  decipher.setAuthTag(stored.subarray(-16));
  return Buffer.concat([decipher.update(stored.subarray(12, -16)), decipher.final()]);
}

/** The name without folders, control characters, or marks that make "fdp.exe" read as "exe.pdf". */
function cleanName(value) {
  const name = String(value ?? '').toWellFormed().split(/[\\/]/).pop().replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '').trim();
  if (!name) throw new HttpError(400, 'That file has no name');
  const characters = [...name];
  if (characters.length <= 150) return name;
  const ending = /\.[^.]{1,10}$/.exec(name)?.[0] ?? '';
  return characters.slice(0, 150 - ending.length).join('') + ending;
}

function dispositionOf(kind, name) {
  const plain = name.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${plain}"; filename*=UTF-8''${encoded}`;
}

/** `blobs` is where the encrypted parts go, see blobs.js. */
export function createFiles({ storage, blobs }) {
  const router = express.Router();
  const json = express.json({ limit: '10kb' });

  /** Problems of the file storage are nobody's fault here, and may name accounts or addresses. */
  const stored = async (work) => {
    try {
      return await work;
    } catch (err) {
      console.error('The file storage failed:', err);
      throw new HttpError(502, 'The file storage didn’t answer as it should. Try again in a moment.');
    }
  };

  /** Counts what is about to be sent or read, where the storage allows only so much in a month. */
  async function count(use, message) {
    if (blobs.room && !(await storage.files.use(use, blobs.room))) throw new HttpError(429, message);
  }

  const gone = (what) => new HttpError(404, `That ${what} no longer exists, or isn’t shared with you`);
  const answer = (res, result, what = 'file') => {
    if (!result) throw gone(what);
    res.json({ ok: true, ...result });
  };

  // ---------- adding: announce it, send the parts, finish

  router.post('/files', json, async (req, res) => {
    const { taskId, size } = req.body ?? {};
    const name = cleanName(req.body?.name);
    if (!Number.isSafeInteger(size) || size < 1) throw new HttpError(400, 'That file is empty');
    if (size > MAX_BYTES) throw new HttpError(413, `Files can be up to ${megabytes(MAX_BYTES)}`);
    const parts = Math.ceil(size / PART_BYTES);
    if (!(await req.store.files.mayAdd(String(taskId)))) throw gone('task');
    const id = crypto.randomUUID();
    const info = { id, name, size, by: storage.accounts ? req.user.id : null, addedAt: new Date().toISOString() };
    const key = crypto.randomBytes(32).toString('base64');
    if (!(await req.store.files.begin({ id, taskId: String(taskId), info, key, size, parts, maxBytes: blobs.room?.bytes }))) {
      throw new HttpError(413, `The file storage is full (${megabytes(blobs.room.bytes)}). Deleting files makes room within two days.`);
    }
    res.json({ ok: true, id, partBytes: PART_BYTES });
  });

  router.post('/files/:id/parts/:index', express.raw({ type: 'application/octet-stream', limit: PART_BYTES }), async (req, res) => {
    const { id } = req.params;
    const index = Number(req.params.index);
    const file = await req.store.files.underway(id);
    if (!file) throw gone('file');
    const expected = index === file.parts - 1 ? file.size - index * PART_BYTES : PART_BYTES;
    if (!Number.isInteger(index) || index < 0 || index >= file.parts || req.body?.length !== expected) {
      throw new HttpError(400, 'That isn’t the part of the file that was expected');
    }
    await count({ uploads: 1 }, 'As many files were added in the last month as the file storage allows. Try again in a few days.');
    await stored(blobs.put(pathOf(id, index), encrypt(file.key, req.body, labelOf(id, index, file.parts))));
    if (!(await req.store.files.received(id, index, expected)) && !(await req.store.files.find(id))) {
      // The file was given up while this part was on its way, so nothing else would remove it.
      await stored(blobs.remove([pathOf(id, index)]));
      throw gone('file');
    }
    res.json({ ok: true });
  });

  router.post('/files/:id/finish', json, async (req, res) => {
    const result = await req.store.files.finish(req.params.id);
    if (!result) throw new HttpError(409, 'The file didn’t arrive completely. Add it again.');
    answer(res, result);
  });

  // ---------- opening

  router.get('/files/:id', async (req, res) => {
    const { id } = req.params;
    const file = await req.store.files.find(id);
    if (!file) throw gone('file');
    const { name, size } = file.info;
    await count({ reads: file.parts, bytesRead: size }, 'Files were opened as often in the last month as the file storage allows. Try again in a few days.');
    const read = async (index) => {
      const bytes = await stored(blobs.get(pathOf(id, index)));
      if (!bytes) throw new HttpError(404, 'The contents of this file are missing from the file storage');
      try {
        return decrypt(file.key, bytes, labelOf(id, index, file.parts));
      } catch {
        throw new HttpError(500, 'This file is damaged, so it can’t be opened');
      }
    };
    const first = await read(0); // Before anything is sent, so a problem still gets a proper answer.

    const type = SHOWN.get(/\.([^.]+)$/.exec(name)?.[1].toLowerCase());
    const show = type && req.query.download === undefined;
    res.set({
      'Content-Type': type ?? 'application/octet-stream',
      'Content-Length': String(size),
      'Content-Disposition': dispositionOf(show ? 'inline' : 'attachment', name),
      // Nothing of it stays in the browser, on the way, or in another site. The general headers in
      // vercel.json leave these addresses out.
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow',
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; object-src 'self'; frame-ancestors 'none'",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Referrer-Policy': 'no-referrer',
    });
    async function* parts() {
      yield first;
      for (let index = 1; index < file.parts; index++) yield await read(index);
    }
    try {
      await pipeline(Readable.from(parts()), res);
    } catch (err) {
      // Too late for an error message. Breaking off makes the browser report a failed download.
      if (err.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error('A file could not be sent completely:', err);
      res.destroy();
    }
  });

  // ---------- deleting, and taking that back

  router.post('/files/:id/remove', json, async (req, res) => answer(res, await req.store.files.remove(req.params.id)));
  router.post('/files/:id/restore', json, async (req, res) => answer(res, await req.store.files.restore(req.params.id)));

  return {
    router,
    maxBytes: MAX_BYTES,

    /** Erases what was deleted more than a day ago, and what never arrived completely. */
    async tidy() {
      await storage.files.expire(); // From here on nobody can read them, whatever happens next.
      let removed = 0;
      let problem = null;
      let after = '';
      for (;;) {
        const files = await storage.files.toRemove(after, REMOVE_AT_ONCE);
        if (!files.length) break;
        after = files.at(-1).id;
        try {
          await blobs.remove(files.flatMap(pathsOf));
          await storage.files.removed(files.map((file) => file.id));
          removed += files.length;
        } catch (err) {
          problem = err; // These wait for the next time, but don't keep the others waiting.
        }
      }
      if (problem) throw problem;
      return removed;
    },
  };
}
