import { DataFactory } from 'n3';
const { namedNode, literal } = DataFactory;

// LDES clients can't handle blank nodes, so they are never published
export function toTerm(binding) {
  if (binding.type === 'uri') return namedNode(binding.value);
  if (binding.type === 'bnode') {
    throw new Error(`Blank node _:${binding.value} can't be published`);
  }
  return literal(
    binding.value,
    binding['xml:lang'] ||
      (binding.datatype ? namedNode(binding.datatype) : undefined),
  );
}

export function chunk(array, size) {
  const chunks = [];
  for (let i = 0; i < array.length; i += size) {
    chunks.push(array.slice(i, i + size));
  }
  return chunks;
}
