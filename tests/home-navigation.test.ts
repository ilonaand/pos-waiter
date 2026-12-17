import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applicationHomeItems,
  homeDestinations,
  applicationStartHref,
  homeLocaleHref,
  isApplicationDestination,
} from '../src/home-navigation';

test('home keeps localized groups, removes infrastructure and deduplicates destinations', () => {
  const result = applicationHomeItems([
    {
      id: 'group',
      label: 'Работа',
      children: [
        { id: 'first', label: 'Первая', href: '/first?locale=ru' },
        { id: 'duplicate', label: 'Alias', href: '/first?locale=en' },
        { id: 'second', label: 'Вторая', href: '/second' },
      ],
    },
    {
      id: 'empty',
      label: 'Empty',
      children: [{ id: 'root', label: 'Root', href: '/?home=1' }],
    },
    ...[
      '/profile',
      '/user-rights',
      '/api/private',
      '/login',
      '/signup',
      '/setup',
    ].map((href) => ({ id: href, label: href, href })),
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0]!.label, 'Работа');
  assert.deepEqual(
    homeDestinations(result).map((item) => item.href),
    ['/first?locale=ru', '/second']
  );
  assert.deepEqual(
    applicationHomeItems([{ id: 'root', label: 'Root', href: '/' }]),
    []
  );
});

test('explicit application starts resolve only safe available application destinations', () => {
  const screens = [
    { stableRef: 'page:first', href: '/data/first' },
    { stableRef: 'entity:fixture:Record', href: '/data/first' },
    { stableRef: 'route:/custom', href: '/custom' },
    { stableRef: 'route:/', href: '/?home=1' },
    { stableRef: 'route:/profile', href: '/profile' },
  ];
  for (const ref of ['page:first', 'entity:fixture:Record'])
    assert.equal(applicationStartHref(ref, screens), '/data/first');
  assert.equal(applicationStartHref('route:/custom', screens), '/custom');
  for (const ref of [undefined, 'missing', 'route:/', 'route:/profile'])
    assert.equal(applicationStartHref(ref, screens), undefined);
  for (const href of [
    '//remote.invalid',
    '/x/../',
    '/%2e%2e',
    '/data/[id]',
    '/profile/edit',
    '/\\remote',
    '/bad%',
  ])
    assert.equal(isApplicationDestination(href), false, href);
  assert.equal(
    homeLocaleHref('/first?filter=a&locale=en#section', 'ru'),
    '/first?filter=a&locale=ru#section'
  );
});
