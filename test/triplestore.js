import { Store, namedNode } from 'oxigraph';
import { SOURCE_GRAPH } from '../constants';

const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';
const RDF_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';

let store = new Store();

// a graph that isn't SOURCE_GRAPH
const OTHER_GRAPH = 'http://ex.org/graphs/other';

export function load(ttl, other = '') {
  store = new Store();
  store.load(ttl, {
    format: 'text/turtle',
    to_graph_name: namedNode(SOURCE_GRAPH),
  });
  store.load(other, {
    format: 'text/turtle',
    to_graph_name: namedNode(OTHER_GRAPH),
  });
}

export async function querySudo(query) {
  const bindings = store
    .query(query, { use_default_graph_as_union: true })
    .map((result) => toBindings(toRow(result)));
  return { results: { bindings } };
}

export async function updateSudo(query) {
  store.update(query);
}

function toRow(result) {
  if (result.subject) {
    return { s: result.subject, p: result.predicate, o: result.object };
  }
  return Object.fromEntries(result);
}

function toBindings(row) {
  const bindings = {};
  for (const variable in row) bindings[variable] = toBinding(row[variable]);
  return bindings;
}

function toBinding(term) {
  if (term.termType === 'NamedNode') return { type: 'uri', value: term.value };
  if (term.termType === 'BlankNode')
    return { type: 'bnode', value: term.value };
  if (term.language) {
    return { type: 'literal', value: term.value, 'xml:lang': term.language };
  }
  if ([XSD_STRING, RDF_LANG_STRING].includes(term.datatype.value)) {
    return { type: 'literal', value: term.value };
  }
  return { type: 'literal', value: term.value, datatype: term.datatype.value };
}
