import { toTerm } from '../lib/utils';

test('a blank node is never published', () => {
  expect(() => toTerm({ type: 'bnode', value: 'b0' })).toThrow(
    "Blank node _:b0 can't be published",
  );
});

test('uris and literals are turned into terms', () => {
  expect(toTerm({ type: 'uri', value: 'http://ex.org/1' }).termType).toBe(
    'NamedNode',
  );
  const title = toTerm({ type: 'literal', value: 'Budget', 'xml:lang': 'nl' });
  expect([title.value, title.language]).toEqual(['Budget', 'nl']);
});
