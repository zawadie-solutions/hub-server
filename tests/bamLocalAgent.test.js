// BAM Local Agent: monthly monitoring, outreach tracking and adult-event rules.
import { describe, it, expect } from 'vitest';
import { planRefresh, groupKey, outreachProblem, isAdultRequest, weakSource, mentionsGroup, vouchedFor } from '../apps/bam-local-agent/src/services/monitoring.js';
import { publicUrl, publicLookup, publicFetch } from '../apps/bam-local-agent/src/services/publicWeb.js';

const entry = (id, content, embedding, reviewed = false, chunkType = 'event') => ({ id, content, embedding, reviewed, chunkType });
const found = (content, embedding, chunkType = 'event') => ({ content, embedding, chunkType });

describe('planRefresh: a new research run', () => {
  it('inserts everything unlabelled the first time', () => {
    const plan = planRefresh([], [found('Fall festival in October', [1, 0])]);
    expect(plan.insert).toMatchObject([{ change: null, replaces: null }]);
    expect(plan.archive).toEqual([]);
  });

  it('keeps an unchanged or merely reworded fact, and its review', () => {
    const current = [entry(1, 'Fall festival every October on Main Street', [1, 0], true)];
    const plan = planRefresh(current, [found('Every October the fall festival is on Main Street', [0.99, 0.05])]);
    expect(plan).toEqual({ insert: [], archive: [], notFound: [] });
  });

  it('treats a new date as a change even when the wording is nearly identical', () => {
    const current = [entry(1, 'Spring Break: April 6 - 10, 2026', [1, 0], true, 'school')];
    const plan = planRefresh(current, [found('Spring Break: April 5 - 9, 2027', [1, 0.01], 'school')]);
    expect(plan.insert).toMatchObject([{ change: 'updated', replaces: 1 }]);
    expect(plan.archive).toEqual([]);   // the reviewed version stays in use until the new one is approved
  });

  it('pairs entries that differ only in dates, however low the similarity score', () => {
    const plan = planRefresh([entry(1, 'Spring Break: April 6 - 10, 2026', [1, 0], true, 'school')], [found('Spring Break: March 29 - April 2, 2027', [0, 1], 'school')]);
    expect(plan.insert).toMatchObject([{ change: 'updated', replaces: 1 }]);
    expect(plan.notFound).toEqual([]);
  });

  it('never drops a reviewed entry that was not found again', () => {
    const plan = planRefresh([entry(1, 'Robotics fair', [1, 0], true), entry(2, 'Old craft show', [0, 1])], [found('Comic convention', [-1, 0])]);
    expect(plan.notFound).toEqual([1]);
    expect(plan.archive).toEqual([2]);
    expect(plan.insert).toMatchObject([{ change: 'new', replaces: null }]);
  });

  it('archives an unreviewed entry that a newer version replaces', () => {
    const plan = planRefresh([entry(1, 'Population 55,000', [1, 0], false, 'demographic')], [found('Population 58,000', [0.95, 0.1], 'demographic')]);
    expect(plan.archive).toEqual([1]);
    expect(plan.insert).toMatchObject([{ change: 'updated', replaces: null }]);
  });

  it('does not match entries of different types', () => {
    const plan = planRefresh([entry(1, 'Same words', [1, 0], true, 'school')], [found('Same words', [1, 0], 'event')]);
    expect(plan.insert).toHaveLength(1);
    expect(plan.notFound).toEqual([1]);
  });
});

describe('outreach groups', () => {
  it('recognises the same group under small name differences', () => {
    expect(groupKey("The Atlanta LEGO Users' Group, Inc.")).toBe(groupKey('Atlanta Lego User Group'));
    expect(groupKey('Smyrna Rotary Club')).not.toBe(groupKey('Smyrna Lions Club'));
  });

  it('needs a review before outreach can be recorded', () => {
    expect(outreachProblem({ status: 'contacted', reviewed: false })).toMatch(/reviewed/);
    expect(outreachProblem({ status: 'not_a_fit', reviewed: false })).toBeNull();
    expect(outreachProblem({ status: 'booked', reviewed: true })).toBeNull();
    expect(outreachProblem({ status: 'maybe', reviewed: true })).toBe('Unknown status.');
  });
});

describe('isAdultRequest', () => {
  it.each(['Plan an adult birthday party', 'a 21+ build night', 'team building event for a local company', 'Ideas for AFOLs', "an adults' night"])('yes: %s', (q) => {
    expect(isAdultRequest(q)).toBe(true);
  });
  it.each(['Plan a birthday party for kids', 'A build night for kids and adults', 'An all ages event for adults and families', 'What should we run for Spring Break?'])('no: %s', (q) => {
    expect(isAdultRequest(q)).toBe(false);
  });
});

describe('group sources', () => {
  const today = new Date('2026-12-14');
  it.each(['https://www.yellowpages.com/smyrna-ga/clubs', 'https://www.youtube.com/watch?v=abc', 'https://someone.blogspot.com/2017/'])('rejects %s', (url) => {
    expect(weakSource(url, today)).toBeTruthy();
  });
  it('accepts an organisation page', () => {
    expect(weakSource('https://dixielug.org/about', today)).toBeNull();
    expect(weakSource('https://example.org/news/2026/05/club', today)).toBeNull();
  });
  it('requires the page or its address to name the group', () => {
    expect(mentionsGroup('Join the American Legion, Smyrna Post 160, on Monday', 'https://example.org', 'American Legion Post 160')).toBe(true);
    expect(mentionsGroup('', 'https://www.facebook.com/DixieLUG', 'DixieLUG')).toBe(true);
    expect(mentionsGroup('A reading club at the library', 'https://example.org', 'Vinings Club')).toBe(false);
    expect(mentionsGroup('', 'https://www.facebook.com/groups/123', 'Vinings Club')).toBe(false);
  });
});

describe('groups whose page refuses the app', () => {
  const group = (url) => ({ name: 'Adult Athletics', sources: [url] });
  const refused = async () => null;
  it('keeps an official one, marked for a hand check', async () => {
    const { kept } = await vouchedFor([group('https://www.smyrnaga.gov/athletics')], { read: refused });
    expect(kept[0].check_by_hand).toBe(true);
  });
  it('drops an unofficial one', async () => {
    const { kept, dropped } = await vouchedFor([group('https://example.com/athletics')], { read: refused });
    expect(kept).toEqual([]);
    expect(dropped).toHaveLength(1);
  });
  it('drops an official page that is readable but does not name the group', async () => {
    const { kept } = await vouchedFor([group('https://www.smyrnaga.gov/athletics')], { read: async () => 'Parking permits' });
    expect(kept).toEqual([]);
  });
  it('does not mark a group its page names', async () => {
    const { kept } = await vouchedFor([group('https://www.smyrnaga.gov/a')], { read: async () => 'Adult Athletics leagues' });
    expect(kept[0].check_by_hand).toBe(false);
  });
});

it('accepts a three-letter organisation its page names', () => {
  expect(mentionsGroup('Top employers: UCB, GLOCK', 'https://example.org', 'UCB')).toBe(true);
});

describe('fetching cited pages', () => {
  it.each(['http://127.0.0.1/', 'http://localhost/', 'http://[::1]/', 'http://169.254.169.254/latest', 'http://10.0.0.5/', 'http://example.com:3306/', 'ftp://example.com/', 'http://a:b@example.com/', 'http://db.internal/'])('refuses %s', (url) => {
    expect(() => publicUrl(url)).toThrow();
  });
  it('refuses a public name that resolves to a private address', () => {
    let error;
    publicLookup('sneaky.example.com', {}, (e) => { error = e; }, (h, o, cb) => cb(null, [{ address: '192.168.1.10', family: 4 }]));
    expect(error?.code).toBe('EBLOCKED');
  });
  it('refuses a redirect to a private address without requesting it', async () => {
    const asked = [];
    const request = async (url) => { asked.push(url.href); return { status: 302, location: 'http://127.0.0.1/admin' }; };
    await expect(publicFetch('https://example.com/', { request })).rejects.toThrow();
    expect(asked).toEqual(['https://example.com/']);
  });
});
