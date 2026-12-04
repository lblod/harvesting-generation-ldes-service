// The feed of a bestuur. Every resource below is a member of its own: it is versioned on its own, and links to other
// resources point to their original IRI, never to a version.
//
// A member kind is:
// - where: what ?s must match to be published
// - properties: the properties of ?s that are published
// - objectFilters (optional): a property listed here is only published for the objects ?o that match the pattern

export const prefixes = `
PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>
PREFIX besluit: <http://data.vlaanderen.be/ns/besluit#>
PREFIX eli: <http://data.europa.eu/eli/ontology#>
PREFIX dct: <http://purl.org/dc/terms/>
PREFIX prov: <http://www.w3.org/ns/prov#>
PREFIX mu: <http://mu.semte.ch/vocabularies/core/>
PREFIX sro: <https://data.vlaanderen.be/ns/slimmeraadpleegomgeving#>
PREFIX schema: <https://schema.org/>
PREFIX dossier: <https://data.omgeving.vlaanderen.be/ns/dossier#>
PREFIX adms: <http://www.w3.org/ns/adms#>
`;

// A zitting is published when it has its orgaan. Everything else is published when it hangs on a public agendapunt
// of a published zitting.
const zitting = (z) =>
  `${z} a besluit:Zitting ; besluit:isGehoudenDoor [] ; prov:wasDerivedFrom [] .`;
const publicAgendapunt = (a) =>
  `${zitting('?zitting')} ?zitting besluit:behandelt ${a} . ${a} besluit:geplandOpenbaar true .`;
const behandeling = (b) =>
  `${publicAgendapunt('?agendapunt')} ${b} dct:subject ?agendapunt .`;
const besluit = (b) =>
  `${behandeling('?behandeling')} ${b} a besluit:Besluit ; prov:wasGeneratedBy ?behandeling ; prov:wasDerivedFrom [] .`;

export const members = [
  {
    // zitting
    where: zitting('?s'),
    properties: [
      'rdf:type',
      'besluit:isGehoudenDoor',
      'prov:wasDerivedFrom',
      'besluit:geplandeStart',
      'prov:startedAtTime',
      'prov:endedAtTime',
      'prov:atLocation',
      'besluit:heeftAanwezigeBijStart',
      'besluit:heeftVoorzitter',
      'besluit:heeftSecretaris',
      'besluit:behandelt',
      'besluit:heeftNotulen',
      'besluit:heeftBesluitenlijst',
      'besluit:heeftZittingsverslag',
      'mu:uuid',
    ],
    objectFilters: {
      'besluit:behandelt': '?o besluit:geplandOpenbaar true .',
    },
  },
  {
    // agendapunt
    where: `${publicAgendapunt('?s')} ?s dct:title [] ; prov:wasDerivedFrom [] .`,
    properties: [
      'rdf:type',
      'dct:title',
      'prov:wasDerivedFrom',
      'dct:description',
      'besluit:geplandOpenbaar',
      '<http://data.vlaanderen.be/ns/besluit#Agendapunt.type>',
      'besluit:aangebrachtNa',
      'besluit:heeftOntwerpbesluit',
      'dct:references',
      'mu:uuid',
    ],
  },
  {
    // behandeling
    where: `${behandeling('?s')} ?s besluit:openbaar [] ; prov:wasDerivedFrom [] .`,
    properties: [
      'rdf:type',
      'dct:subject',
      'besluit:openbaar',
      'prov:wasDerivedFrom',
      'besluit:gebeurtNa',
      'besluit:heeftAanwezige',
      'besluit:heeftVoorzitter',
      'besluit:heeftSecretaris',
      'besluit:heeftUittreksel',
      'besluit:heeftStemming',
      'mu:uuid',
    ],
  },
  {
    // stemming
    where: `${behandeling('?behandeling')} ?behandeling besluit:heeftStemming ?s .
      ?s besluit:onderwerp [] ; besluit:gevolg [] ; prov:wasDerivedFrom [] .`,
    properties: [
      'rdf:type',
      'besluit:onderwerp',
      'besluit:gevolg',
      'prov:wasDerivedFrom',
      'besluit:geheim',
      'besluit:aantalVoorstanders',
      'besluit:aantalTegenstanders',
      'besluit:aantalOnthouders',
      'besluit:heeftStemmer',
      'besluit:heeftVoorstander',
      'besluit:heeftTegenstander',
      'besluit:heeftOnthouder',
      'besluit:heeftAanwezige',
      'mu:uuid',
    ],
  },
  {
    // notulen, besluitenlijst, zittingsverslag and uittreksels
    where: `{ ${zitting('?zitting')}
        ?zitting besluit:heeftNotulen|besluit:heeftBesluitenlijst|besluit:heeftZittingsverslag ?s }
      UNION { ${behandeling('?behandeling')} ?behandeling besluit:heeftUittreksel ?s }`,
    properties: [
      'rdf:type',
      'dct:title',
      'prov:value',
      'dct:date',
      'schema:keywords',
      'dct:subject',
      'dossier:informatieclassificatie',
      'adms:identifier',
      'mu:uuid',
    ],
  },
  {
    // besluit
    where: besluit('?s'),
    properties: [
      'rdf:type',
      'prov:wasDerivedFrom',
      'eli:title',
      'eli:description',
      'besluit:motivering',
      'prov:value',
      'eli:title_short',
      'eli:date_publication',
      'eli:first_date_entry_in_force',
      'eli:date_no_longer_in_force',
      'eli:cites',
      'eli:corrects',
      'eli:consolidates',
      'eli:repeals',
      'eli:jurisdiction',
      'eli:passed_by',
      'eli:changes',
      'eli:related_to',
      'eli:type_document',
      'prov:wasGeneratedBy',
      'sro:bekrachtigt',
      'dct:subject',
      'prov:atLocation',
      'eli:has_part',
      'eli:language',
      'mu:uuid',
    ],
  },
  {
    // artikel
    where: `${besluit('?besluit')} ?besluit eli:has_part ?s . ?s prov:value [] ; prov:wasDerivedFrom [] .`,
    properties: [
      'rdf:type',
      'prov:value',
      'prov:wasDerivedFrom',
      'eli:number',
      'eli:language',
      'mu:uuid',
    ],
  },
];

// A resource that loses one of these types gets a tombstone
export const tombstoneTypes = [
  'http://data.vlaanderen.be/ns/besluit#Zitting',
  'http://data.vlaanderen.be/ns/besluit#Agendapunt',
  'http://data.vlaanderen.be/ns/besluit#BehandelingVanAgendapunt',
  'http://data.vlaanderen.be/ns/besluit#Stemming',
  'http://data.vlaanderen.be/ns/besluit#Besluit',
  'http://data.vlaanderen.be/ns/besluit#Artikel',
];
