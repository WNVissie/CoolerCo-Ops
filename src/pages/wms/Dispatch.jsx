import UnderConstruction from './UnderConstruction'

export default function Dispatch() {
  return <UnderConstruction icon="📤" title="Dispatch"
    intro="Dispatch is the sending side of a move. It will be part of Transfers, so there is one place to send and receive coolers."
    steps={[
      'Warehouse to warehouse: done in Transfers (scan out here, scan in there).',
      'Coolers that leave for good (scrapped, sold, returned to the client): a transfer with that reason, scanned out, with the paperwork.',
      'Coolers going to stores are not dispatched here: they go out on a route through Picking and Load truck.',
    ]}
    today={[
      { to: '/picking', label: 'Picking', why: 'coolers for today\'s routes' },
      { to: '/wms/transfers', label: 'Transfers', why: 'planned page' },
    ]} />
}
