import { describe, expect, it } from 'vitest';
import { capture } from './capture';
import { buildSeed, projectDefaults, taskDefaults } from './logic';

const TODAY = '2026-11-03'; // a Tuesday
const seed = buildSeed(TODAY);
const stamps = { createdAt: '', updatedAt: '' };
const db = {
  settings: { ...seed.settings, people: [{ id: 'ana', name: 'Ana López', color: 'blue' }, { id: 'ben', name: 'Ben', color: 'red' }] },
  projects: ['Website refresh', 'Office network'].map((name, order) => ({ ...projectDefaults(), ...stamps, id: `p${order}`, name, order })),
  tasks: [{ ...taskDefaults(seed.settings), ...stamps, id: 't', projectId: 'p0', groupId: 'g', tags: ['VPN', 'security'] }],
};
const read = (text: string, keep?: string[]) => capture(text, db, TODAY, keep);

describe('quick add', () => {
  it('takes everything from one line', () => {
    expect(read('Renew the certificate fri !high #security @ana ~2h /network')).toEqual({
      title: 'Renew the certificate',
      tokens: [
        { kind: 'due', text: 'fri', label: 'Due Nov 6' },
        { kind: 'priority', text: '!high', label: 'High' },
        { kind: 'tag', text: '#security', label: '#security' },
        { kind: 'owner', text: '@ana', label: 'Ana López' },
        { kind: 'estimate', text: '~2h', label: '2 h' },
        { kind: 'project', text: '/network', label: 'Office network' },
      ],
      dueDate: '2026-11-06', repeat: null, priorityId: 'high', ownerId: 'ana', projectId: 'p1', tags: ['security'], estimateHours: 2,
    });
  });

  it.each([
    ['today', '2026-11-03'],
    ['by tomorrow', '2026-11-04'],
    ['on Friday', '2026-11-06'],
    ['tuesday', '2026-11-10'],
    ['next friday', '2026-11-13'],
    ['next monday', '2026-11-09'],
    ['next week', '2026-11-09'],
    ['in 3 days', '2026-11-06'],
    ['in 2 weeks', '2026-11-17'],
    ['in 1 month', '2026-12-03'],
    ['dec 24', '2026-12-24'],
    ['24th of December', '2026-12-24'],
    ['January 5th', '2027-01-05'],
    ['Jan 5, 2028', '2028-01-05'],
    ['2026-12-01', '2026-12-01'],
  ])('understands "%s"', (text, date) => {
    expect(read(`Call the vendor ${text}`)).toMatchObject({ title: 'Call the vendor', dueDate: date });
  });

  it.each([
    ['Call the vendor @ana, then file it', { title: 'Call the vendor, then file it', ownerId: 'ana' }],
    ['Renew it !high, #security', { title: 'Renew it', priorityId: 'high', tags: ['security'] }],
    ['Write it down ~2h, today.', { title: 'Write it down.', estimateHours: 2, dueDate: TODAY }],
    ['Takes ~1.5.', { title: 'Takes.', estimateHours: 1.5 }],
    ['Fix the page /website.', { title: 'Fix the page.', projectId: 'p0' }],
    ['Tidy up #security.', { title: 'Tidy up.', tags: ['security'] }],
    ['Update to #v2.1; then #Wi-Fi!', { title: 'Update to; then!', tags: ['v2.1', 'Wi-Fi'] }],
    ['#security.', { title: '#security.', tags: [] }],
    ['Did @ben? !!!', { title: 'Did? !!!', ownerId: 'ben', priorityId: null }],
  ])('leaves punctuation out of what it understands in "%s"', (text, expected) => {
    expect(read(text)).toMatchObject(expected);
  });

  it.each([
    'Prepare the May report',
    'Update the monday.com board',
    'Budget for June 2027',
    'Fix ticket #4512',
    'Mail info@example.com about it',
    'Check A/B test and /etc/hosts',
    'Look into it!',
    'Ask @nobody about !nothing',
    'Meet on Feb 30',
  ])('leaves "%s" alone', (text) => {
    expect(read(text)).toMatchObject({ title: text, tokens: [], dueDate: null });
  });

  it('repeats', () => {
    expect(read('Check backups every monday')).toMatchObject({ title: 'Check backups', dueDate: '2026-11-09', repeat: { every: 1, unit: 'week' } });
    expect(read('Patch servers every 2 months dec 1')).toMatchObject({ title: 'Patch servers', dueDate: '2026-12-01', repeat: { every: 2, unit: 'month' } });
  });

  it('matches names loosely, and keeps the spelling of tags that exist', () => {
    expect(read('X !m')).toMatchObject({ priorityId: 'medium' });
    expect(read('X !1')).toMatchObject({ priorityId: 'critical' });
    expect(read('X @lopez #vpn #new')).toMatchObject({ ownerId: 'ana', tags: ['VPN', 'new'] });
    expect(read('X ~30m')).toMatchObject({ estimateHours: 0.5 });
    expect(read('X ~3')).toMatchObject({ estimateHours: 3 });
  });

  it('leaves out only what was recognized, and can keep it as text', () => {
    expect(read('Order chairs, friday, for Ben').title).toBe('Order chairs, for Ben');
    expect(read('Plan friday drinks', ['friday'])).toMatchObject({ title: 'Plan friday drinks', dueDate: null, tokens: [] });
    expect(read('friday')).toMatchObject({ title: 'friday', dueDate: null, tokens: [] });
  });
});
