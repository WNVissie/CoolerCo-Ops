import UnderConstruction from './UnderConstruction'

export default function Transfers() {
  return <UnderConstruction icon="🔄" title="Transfers"
    intro="Move coolers from one warehouse to another (for example Gauteng to Polokwane), and from the warehouse to the workshop and back. This includes the dispatch (sending) side."
    steps={[
      'Create a transfer: from warehouse, to warehouse, reason (stock balancing, repair elsewhere, branding, client request).',
      'Dispatch: the sending warehouse scans each cooler onto the truck. The coolers show as In transit.',
      'Receive: the other warehouse scans them in. A missing or extra cooler is flagged.',
      'The transfer closes when every cooler is received. Magnum moves go on the COM list to update the warehouse there.',
    ]}
    today={[
      { to: '/wms/bays', label: 'Bay board', why: 'see where coolers are' },
      { to: '/stock', label: 'Asset stock', why: 'stock per warehouse' },
    ]} />
}
