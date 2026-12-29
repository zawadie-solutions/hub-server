// The API on a real Express server and a scratch MySQL database, with the AI faked.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import mysql from 'mysql2/promise';
import sharp from 'sharp';
import dbMod from '../src/db.js';
import aiMod from '../src/ai.js';
import routerMod from '../src/router.js';
import rolesMod from '../src/roles.js';

const serverUrl = process.env.TEST_DATABASE_URL;
const PEOPLE = {
  ann: { email: 'ann@zawadie.com', role: 'employee' },
  mo: { email: 'mo@zawadie.com', role: 'employee' },
  root: { email: 'root@zawadie.com', role: 'admin' },
};

describe.skipIf(!serverUrl)('BAM Design Checker API', () => {
  const name = `bamdc_test_${process.pid}_${Date.now().toString(36)}`;
  let db, server, base, image, outcome, failAi, sent;
  const settings = { model: 'fake', priceIn: 1, priceOut: 1, budgetUsd: 20 };
  const client = {
    responses: {
      async create(request) {
        sent = request;
        if (failAi) throw new Error('down');
        const data = request.text.format.name === 'brand_rules'
          ? { rules: [{ area: 'Logo', text: 'The logo is visible.', required: true }], colors: [{ name: 'Red', hex: '#ff0000' }], formats: [] }
          : { results: [{ id: 'R1', outcome, seen: 'seen', fix: 'fix' }, { id: 'R99', outcome: 'fail', seen: '', fix: '' }] };
        return { output_text: JSON.stringify(data), usage: { input_tokens: 1000, output_tokens: 1000 } };
      },
    },
  };

  async function call(who, method, path, { json, file, fields, origin } = {}) {
    const headers = { 'x-test-user': who, origin: origin ?? base };
    let body;
    if (json) { headers['content-type'] = 'application/json'; body = JSON.stringify(json); }
    if (file) {
      body = new FormData();
      body.append('file', new Blob([file.data]), file.name);
      for (const [k, v] of Object.entries(fields ?? {})) body.append(k, v);
    }
    const res = await fetch(`${base}/api${path}`, { method, headers, body });
    const isJson = res.headers.get('content-type')?.includes('json');
    return { status: res.status, body: isJson ? await res.json() : await res.arrayBuffer(), headers: res.headers };
  }
  const check = (who, data = image, format = 'f1') => call(who, 'POST', '/checks', { file: { data, name: 'post.png' }, fields: { format } });
  const upload = () => call('mo', 'POST', '/rules/guideline', { file: { data: Buffer.from('%PDF-1.4 x'), name: 'g.pdf' } });
  const settle = async () => {
    for (let i = 0; i < 100; i++) {
      const { body } = await call('mo', 'GET', '/rules');
      if (body.working?.status !== 'reading') return body.working;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('still reading');
  };
  const publishRules = async () => {
    await upload();
    await settle();
    return call('mo', 'POST', '/rules/draft/publish');
  };

  beforeAll(async () => {
    const admin = await mysql.createConnection(serverUrl);
    await admin.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4`);
    await admin.end();
    const url = new URL(serverUrl);
    url.pathname = `/${name}`;
    db = dbMod.createDb(url.toString());
    await db.migrate();
    const app = express();
    app.use((req, res, next) => { req.hubUser = PEOPLE[req.get('x-test-user')]; next(); });
    app.use(routerMod.createRouter({ db, ai: aiMod.createAi({ db, client, settings }) }));
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
    image = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: '#ff0000' } }).png().toBuffer();
  });

  afterAll(async () => {
    server?.close();
    await db?.end();
    const admin = await mysql.createConnection(serverUrl);
    await admin.query(`DROP DATABASE IF EXISTS \`${name}\``);
    await admin.end();
  });

  beforeEach(async () => {
    for (const t of ['settings', 'rule_versions', 'checks', 'image_chunks', 'comments', 'ai_usage', 'logos']) await db.query(`DELETE FROM bam_design_${t}`);
    await rolesMod.setManager(db, 'mo@zawadie.com');
    outcome = 'passed';
    failAi = false;
    settings.budgetUsd = 20;
  });

  it('refuses people the hub did not sign in', async () => {
    expect((await call('nobody', 'GET', '/me')).status).toBe(401);
  });

  it('keeps rule changes to the manager and admins', async () => {
    for (const [method, path] of [['POST', '/rules/draft'], ['PUT', '/rules/draft'], ['POST', '/rules/draft/publish'], ['DELETE', '/rules/draft'], ['POST', '/rules/guideline']]) {
      expect((await call('ann', method, path)).status, `${method} ${path}`).toBe(403);
    }
    expect((await call('root', 'POST', '/rules/draft')).status).toBe(201);
    expect((await call('ann', 'GET', '/rules')).body.working).toBeNull();
    expect((await call('ann', 'GET', '/me')).body.role).toBe('user');
    expect((await call('mo', 'GET', '/me')).body.role).toBe('manager');
  });

  it('refuses changes from another site', async () => {
    expect((await call('root', 'POST', '/rules/draft', { origin: 'https://evil.example' })).status).toBe(403);
  });

  it('drafts rules from a PDF and publishes numbered versions', async () => {
    expect((await call('ann', 'GET', '/me')).body.blocked).toBe('no_rules');
    expect((await check('ann')).status).toBe(409);
    expect((await call('mo', 'POST', '/rules/guideline', { file: { data: Buffer.from('not a pdf'), name: 'g.pdf' } })).status).toBe(422);
    const first = (await publishRules()).body.published;
    expect(first).toMatchObject({ number: 1 });
    expect(first.content.rules[0]).toMatchObject({ area: 'Logo', required: true, text: expect.stringContaining('includes an official brand logo') });
    await call('mo', 'POST', '/rules/draft');
    const saved = await call('mo', 'PUT', '/rules/draft', { json: { rules: [{ area: 'Voice', text: 'Be friendly.', required: false }, { area: 'x', text: '  ' }], colors: [{ name: 'bad', hex: 'red' }] } });
    expect(saved.body.working.content.rules).toEqual([{ id: 'R1', area: 'Voice', text: 'Be friendly.', required: false }]);
    expect(saved.body.working.content.colors).toEqual([]);
    expect((await call('ann', 'GET', '/rules')).body.published.number).toBe(1);
    await call('mo', 'POST', '/rules/draft/publish');
    const { body } = await call('ann', 'GET', '/rules');
    expect(body.versions.map((v) => [v.number, v.active])).toEqual([[2, true], [1, false]]);
  });

  it('records a failed reading', async () => {
    failAi = true;
    await upload();
    expect((await settle()).status).toBe('failed');
  });

  it('checks a design, keeps the image and works out the verdict itself', async () => {
    await publishRules();
    outcome = 'fail';
    const made = await check('ann');
    expect(made.status).toBe(201);
    expect(sent.store).toBe(false);
    const { body } = await call('mo', 'GET', `/checks/${made.body.id}`);
    expect(body).toMatchObject({ verdict: 'non_aligned', by: 'ann@zawadie.com', rulesVersion: 1, canDelete: false });
    expect(body.results.map((r) => [r.id, r.outcome])).toEqual([['size', 'passed'], ['palette', 'passed'], ['R1', 'fail'], ['R2', 'cant_tell']]);
    const stored = await call('mo', 'GET', `/checks/${made.body.id}/image`);
    expect(Buffer.from(stored.body).equals(image)).toBe(true);
    expect(stored.headers.get('content-type')).toBe('image/png');
  });

  it('keeps an image larger than a 1 MB database packet', async () => {
    await publishRules();
    const noise = { type: 'gaussian', mean: 128, sigma: 60 };
    const big = await sharp({ create: { width: 1080, height: 1350, channels: 3, noise } }).png().toBuffer();
    expect(big.length).toBeGreaterThan(2 * 1024 * 1024);
    const made = await check('ann', big);
    expect(made.status).toBe(201);
    expect(Buffer.from((await call('ann', 'GET', `/checks/${made.body.id}/image`)).body).equals(big)).toBe(true);
  });

  it('refuses bad files and formats, and saves nothing when the AI fails', async () => {
    await publishRules();
    expect((await check('ann', Buffer.from('hello'))).status).toBe(422);
    expect((await check('ann', image, 'nope')).status).toBe(422);
    expect((await check('ann', Buffer.alloc(10 * 1024 * 1024 + 1))).status).toBe(413);
    failAi = true;
    expect((await check('ann')).status).toBe(502);
    expect((await call('ann', 'GET', '/checks')).body.checks).toEqual([]);
  });

  it('stops at the monthly budget', async () => {
    await publishRules();
    settings.budgetUsd = 0.001;
    expect((await call('ann', 'GET', '/me')).body.blocked).toBe('budget');
    expect((await check('ann')).body.code).toBe('budget');
  });

  it('shares history, takes comments and lets only the owner or an admin delete', async () => {
    await publishRules();
    const a = (await check('ann')).body.id;
    const b = (await check('mo')).body.id;
    expect((await call('mo', 'POST', `/checks/${a}/comments`, { json: { text: '  ' } })).status).toBe(422);
    expect((await call('mo', 'POST', `/checks/${a}/comments`, { json: { text: 'Looks good' } })).status).toBe(201);
    const all = (await call('ann', 'GET', '/checks')).body.checks;
    expect(all.map((c) => [c.id, c.comments])).toEqual([[b, 0], [a, 1]]);
    expect((await call('ann', 'GET', '/checks?mine=1')).body.checks.map((c) => c.id)).toEqual([a]);
    expect((await call('ann', 'GET', '/checks?verdict=non_aligned')).body.checks).toEqual([]);
    expect((await call('mo', 'DELETE', `/checks/${a}`)).status).toBe(403);
    expect((await call('ann', 'DELETE', `/checks/${a}`)).status).toBe(200);
    expect((await call('root', 'DELETE', `/checks/${b}`)).status).toBe(200);
    expect((await call('ann', 'GET', `/checks/${a}`)).status).toBe(404);
    expect((await db.query('SELECT COUNT(*) AS n FROM bam_design_image_chunks'))[0].n).toBe(0);
  });

  describe('reference logos', () => {
    const logoFile = (size = 300, background = '#00a0dd') => sharp({ create: { width: size, height: size, channels: 3, background } }).png().toBuffer();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="100"><rect width="400" height="100" fill="#00a0dd"/></svg>');
    const addLogo = (who, data, fields = { kind: 'current', label: 'Logo' }) => call(who, 'POST', '/logos', { file: { data, name: 'logo.png' }, fields });

    it('lets only the manager or an admin add and remove them, and everyone list and see them', async () => {
      expect((await addLogo('ann', await logoFile())).status).toBe(403);
      const made = await addLogo('mo', await logoFile(), { kind: 'old', label: 'Old banner' });
      expect(made.status).toBe(201);
      expect((await call('ann', 'GET', '/logos')).body.logos).toEqual([{ id: made.body.id, kind: 'old', label: 'Old banner' }]);
      const shown = await call('ann', 'GET', `/logos/${made.body.id}/image`);
      expect(shown.headers.get('content-type')).toBe('image/png');
      expect((await call('ann', 'DELETE', `/logos/${made.body.id}`)).status).toBe(403);
      expect((await call('root', 'DELETE', `/logos/${made.body.id}`)).status).toBe(200);
      expect((await call('ann', 'GET', '/logos')).body.logos).toEqual([]);
      expect((await call('ann', 'GET', `/logos/${made.body.id}/image`)).status).toBe(404);
    });

    it('turns SVG into a PNG, keeps big pictures small and refuses other files', async () => {
      const fromSvg = await addLogo('mo', svg);
      expect(fromSvg.status).toBe(201);
      const png = Buffer.from((await call('mo', 'GET', `/logos/${fromSvg.body.id}/image`)).body);
      expect(png.subarray(1, 4).toString()).toBe('PNG');
      const huge = await sharp({ create: { width: 1400, height: 1000, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 60 } } }).png().toBuffer();
      const big = await addLogo('mo', huge);
      expect(big.status).toBe(201);
      expect(Buffer.from((await call('mo', 'GET', `/logos/${big.body.id}/image`)).body).length).toBeLessThan(450 * 1024);
      expect((await addLogo('mo', Buffer.from('hello'))).status).toBe(422);
      expect((await addLogo('mo', await logoFile(), { kind: 'weird', label: 'x' })).status).toBe(422);
      expect((await addLogo('mo', await logoFile(), { kind: 'current', label: '  ' })).status).toBe(422);
    });

    it('allows at most 8 logos', async () => {
      for (let i = 0; i < 8; i++) expect((await addLogo('mo', await logoFile(100 + i), { kind: 'current', label: `L${i}` })).status).toBe(201);
      expect((await addLogo('mo', await logoFile(), { kind: 'current', label: 'ninth' })).status).toBe(409);
    });

    it('sends them with every check, before the design', async () => {
      await publishRules();
      await addLogo('mo', await logoFile(), { kind: 'current', label: 'Current wordmark' });
      await addLogo('mo', await logoFile(200, '#ffffff'), { kind: 'old', label: 'Old banner' });
      expect((await check('ann')).status).toBe(201);
      const content = sent.input[0].content;
      const images = content.filter((c) => c.type === 'input_image');
      expect(images).toHaveLength(3);
      const texts = content.filter((c) => c.type === 'input_text').map((c) => c.text).join('\n');
      expect(texts).toContain('CURRENT logo: Current wordmark');
      expect(texts).toContain('OLD logo: Old banner');
      expect(content.at(-1)).toMatchObject({ type: 'input_image' });
      expect(content.at(-1).image_url).toContain(image.toString('base64').slice(0, 40));
    });
  });

  it('has one manager at a time', async () => {
    await rolesMod.setManager(db, 'Ann@zawadie.com');
    expect((await call('mo', 'GET', '/me')).body.role).toBe('user');
    expect((await call('ann', 'GET', '/me')).body.role).toBe('manager');
    await rolesMod.clearIfManager(db, 'mo@zawadie.com');
    expect(await rolesMod.getManager(db)).toBe('ann@zawadie.com');
    await rolesMod.clearIfManager(db, 'ANN@zawadie.com');
    expect(await rolesMod.getManager(db)).toBeNull();
  });
});
